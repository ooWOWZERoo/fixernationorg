// Marketplace commission: loads the facts, applies commission-guard.ts, and
// writes the result. Every function takes the caller's transaction or client,
// so there is no database import and this can be unit tested.
//
// Commission is always paid out of the platform's fee (owner decision D4).
import type { CommissionLedgerStatus, Prisma } from "@prisma/client";
import { marketAuditTx, type MarketActor } from "./audit-row";
import {
  centsToDecimal, evaluateCommission, rateToBps, selfDealingReason,
  type CommissionBlockReason, type CommissionInput, type GuardAffiliate, type GuardSeller, type SelfDealingReason,
} from "./commission-guard";
import { MarketRuleError } from "./errors";
import { lockJournal, postJournalWith, txLedgerStore } from "./ledger-core";

/** CommissionLedger.sourceType for the mirror row. Its sourceRef is the order line id. */
export const MARKET_COMMISSION_SOURCE = "MARKET_ORDER_LINE";

const DAY_MS = 86_400_000;

/** The affiliate's assignment isn't ACTIVE, so there is nobody to pay. Checked while loading, before the guard runs. */
export type AccrualBlockReason = CommissionBlockReason | "AFFILIATE_NOT_ACTIVE";

type Reader = Pick<Prisma.TransactionClient, "seller" | "affiliateAssignment">;

export interface CommissionContext {
  seller: GuardSeller;
  /** Null when the assignment is missing or not ACTIVE. */
  affiliate: GuardAffiliate | null;
  rule: CommissionInput["rule"];
  pendingDays: number;
}

async function loadGuardSeller(client: Pick<Reader, "seller">, sellerId: string): Promise<GuardSeller> {
  const seller = await client.seller.findUnique({
    where: { id: sellerId },
    select: { ownerUserId: true, stripeAccountId: true, members: { select: { userId: true } } },
  });
  // Never treat an unknown seller as "not related".
  if (!seller) throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
  return { ownerUserId: seller.ownerUserId, stripeAccountId: seller.stripeAccountId, memberUserIds: seller.members.map((m) => m.userId) };
}

/**
 * Only active rules scoped to MARKET count; a catch-all rule never does. The
 * highest percentage wins, as it does for other commissions. A FLAT rule is
 * returned only when there is no percentage rule, so the guard can say why.
 */
export async function loadCommissionContext(client: Reader, ids: { affiliateId: string; sellerId: string }): Promise<CommissionContext> {
  const seller = await loadGuardSeller(client, ids.sellerId);
  const assignment = await client.affiliateAssignment.findFirst({
    where: { id: ids.affiliateId, status: "ACTIVE" },
    select: {
      userId: true,
      stripeConnectId: true,
      commissionRules: {
        where: { active: true, appliesTo: "MARKET" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { type: true, rate: true, pendingDays: true },
      },
    },
  });
  if (!assignment) return { seller, affiliate: null, rule: null, pendingDays: 0 };

  let best: { type: "PERCENTAGE" | "FLAT"; rateBps: number; pendingDays: number } | null = null;
  for (const r of assignment.commissionRules) {
    if (r.type !== "PERCENTAGE") {
      best ??= { type: "FLAT", rateBps: 0, pendingDays: r.pendingDays };
      continue;
    }
    const rateBps = rateToBps(String(r.rate));
    if (rateBps === null) continue; // over 100%: can't be a real rate
    if (best === null || best.type === "FLAT" || rateBps > best.rateBps) best = { type: "PERCENTAGE", rateBps, pendingDays: r.pendingDays };
  }
  return {
    seller,
    affiliate: { affiliateUserId: assignment.userId, affiliateStripeConnectId: assignment.stripeConnectId },
    rule: best && { type: best.type, rateBps: best.rateBps },
    pendingDays: best?.pendingDays ?? 0,
  };
}

export interface LineCommissionInput {
  orderId: string;
  subOrderId: string;
  lineId: string;
  sellerId: string;
  /** AffiliateAssignment id behind the promo code. */
  affiliateId: string;
  promoCode: string;
  buyerUserId: string;
  /** List price times quantity. */
  listCents: number;
  /** The platform fee on this line. */
  feeCents: number;
  /** From the line's terms. Basis points of the list price. */
  commissionCapBps: number | null;
  simulated: boolean;
}

export type LineCommissionResult =
  | { status: "accrued"; commissionCents: number; commissionLedgerId: string }
  | { status: "already_accrued"; commissionCents: number }
  | { status: "blocked"; reason: AccrualBlockReason }
  /** Allowed, but it rounds down or is capped to nothing. */
  | { status: "zero" };

export const commissionJournalId = (lineId: string): string => "line:" + lineId + ":commission";

/**
 * The authoritative self-commission check, and the accrual itself. Call it once
 * per line inside the transaction that marks the order paid. The buyer's
 * discount is separate and is never changed here.
 */
export async function accrueLineCommission(tx: Prisma.TransactionClient, input: LineCommissionInput, now: Date = new Date()): Promise<LineCommissionResult> {
  const journalId = commissionJournalId(input.lineId);
  // Look first: on a replay the rule may have changed, and the first answer stands.
  await lockJournal(tx, journalId);
  const posted = await tx.marketLedgerEntry.findFirst({ where: { journalId, account: "COMMISSION_PAYABLE" }, select: { amountCents: true } });
  if (posted) return { status: "already_accrued", commissionCents: -posted.amountCents };

  const audit = (action: string, metadata: Record<string, unknown>) =>
    marketAuditTx(tx, action, {
      actor: "system",
      resource: "MarketOrderLine",
      resourceId: input.lineId,
      metadata: { ...metadata, orderId: input.orderId, sellerId: input.sellerId, affiliateId: input.affiliateId, simulated: input.simulated },
    });

  const context = await loadCommissionContext(tx, input);
  const decision = context.affiliate && evaluateCommission({
    ...context.affiliate,
    buyerUserId: input.buyerUserId,
    seller: context.seller,
    rule: context.rule,
    feeCents: input.feeCents,
    listCents: input.listCents,
    terms: { commissionCapBps: input.commissionCapBps },
  });
  if (!decision || !decision.allowed) {
    const reason: AccrualBlockReason = decision ? decision.blockedReason : "AFFILIATE_NOT_ACTIVE";
    await audit("market.commission.blocked", { reason, stage: "accrual" });
    return { status: "blocked", reason };
  }
  const { commissionCents } = decision;
  if (commissionCents === 0) {
    await audit("market.commission.zero", { listCents: input.listCents, feeCents: input.feeCents });
    return { status: "zero" };
  }

  const shared = {
    type: "COMMISSION_ACCRUAL" as const,
    sellerId: input.sellerId, affiliateId: input.affiliateId,
    orderId: input.orderId, subOrderId: input.subOrderId, lineId: input.lineId,
  };
  await postJournalWith(txLedgerStore(tx, "system"), {
    journalId,
    simulated: input.simulated,
    entries: [
      { ...shared, account: "PLATFORM_REVENUE", amountCents: commissionCents },
      { ...shared, account: "COMMISSION_PAYABLE", amountCents: -commissionCents },
    ],
  });

  const rateBps = context.rule?.rateBps ?? 0;
  const pendingUntil = context.pendingDays > 0 ? new Date(now.getTime() + context.pendingDays * DAY_MS) : null;
  // The mirror row feeds the existing Commissions page and payouts.
  const mirror = await tx.commissionLedger.create({
    data: {
      affiliateId: input.affiliateId,
      sourceType: MARKET_COMMISSION_SOURCE,
      sourceRef: input.lineId,
      description: (input.simulated ? "[Simulated] " : "") + "Promo code " + input.promoCode + ": marketplace sale",
      grossAmount: centsToDecimal(input.listCents),
      commissionRate: (rateBps / 10_000).toFixed(4),
      commissionAmount: centsToDecimal(commissionCents),
      status: pendingUntil ? "PENDING" : "APPROVED",
      pendingUntil,
      ...(pendingUntil ? {} : { approvedAt: now }),
    },
    select: { id: true },
  });
  await audit("market.commission.accrued", { commissionCents, rateBps, commissionLedgerId: mirror.id });
  return { status: "accrued", commissionCents, commissionLedgerId: mirror.id };
}

const APPROVABLE: CommissionLedgerStatus[] = ["PENDING", "ON_HOLD"];

export type ApprovalCheck = { ok: true } | { ok: false; reason: SelfDealingReason };

/**
 * Runs just before a commission is approved. If the affiliate has since joined
 * the seller's team or now shares its payout account, the commission is
 * reversed instead. Only that part of the guard runs again: a rule that was
 * switched off later doesn't take back a commission already earned, and the
 * buyer can't change. Commissions from outside the marketplace pass untouched.
 */
export async function recheckCommissionForApproval(
  tx: Prisma.TransactionClient,
  commissionLedgerId: string,
  actor: MarketActor | "system",
  now: Date = new Date(),
): Promise<ApprovalCheck> {
  const mirror = await tx.commissionLedger.findUnique({
    where: { id: commissionLedgerId },
    select: { sourceType: true, sourceRef: true, affiliate: { select: { userId: true, stripeConnectId: true } } },
  });
  if (!mirror || mirror.sourceType !== MARKET_COMMISSION_SOURCE) return { ok: true };

  const lineId = mirror.sourceRef;
  const accrual = lineId
    ? await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(lineId), account: "COMMISSION_PAYABLE" } })
    : null;
  // Without the original entry there is no way to tell who the seller was, so don't approve.
  if (!lineId || !accrual?.sellerId) {
    throw new MarketRuleError("commission_unverifiable", "This marketplace commission has no matching ledger entry, so it can't be approved.");
  }

  const seller = await loadGuardSeller(tx, accrual.sellerId);
  const reason = selfDealingReason({ affiliateUserId: mirror.affiliate.userId, affiliateStripeConnectId: mirror.affiliate.stripeConnectId }, seller);
  if (!reason) return { ok: true };

  const changed = await tx.commissionLedger.updateMany({
    where: { id: commissionLedgerId, status: { in: APPROVABLE } },
    data: {
      status: "REVERSED",
      reversedAt: now,
      reversedBy: actor === "system" ? "system:market" : actor.id ?? null,
      reversalReason: "Self-commission: " + reason,
    },
  });
  if (changed.count !== 1) throw new MarketRuleError("commission_changed", "This commission changed while it was being checked. Reload and try again.");

  // Whatever is still owed on this line, in case a refund already took some back.
  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: { lineId, account: "COMMISSION_PAYABLE" }, _sum: { amountCents: true } });
  const owedCents = -(_sum.amountCents ?? 0);
  if (owedCents > 0) {
    const shared = {
      type: "COMMISSION_REVERSAL" as const,
      sellerId: accrual.sellerId, affiliateId: accrual.affiliateId,
      orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId,
    };
    await postJournalWith(txLedgerStore(tx, actor), {
      journalId: commissionJournalId(lineId) + ":blocked",
      simulated: accrual.simulated,
      entries: [
        { ...shared, account: "COMMISSION_PAYABLE", amountCents: owedCents },
        { ...shared, account: "PLATFORM_REVENUE", amountCents: -owedCents },
      ],
    });
  }
  await marketAuditTx(tx, "market.commission.blocked", {
    actor,
    resource: "CommissionLedger",
    resourceId: commissionLedgerId,
    metadata: { reason, stage: "approval", reversedCents: Math.max(owedCents, 0), lineId, sellerId: accrual.sellerId, simulated: accrual.simulated },
  });
  return { ok: false, reason };
}
