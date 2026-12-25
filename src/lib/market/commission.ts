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
import { maskText } from "./scrub";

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
 * The authoritative self-commission check, and the accrual itself. The buyer's
 * discount is separate and is never changed here.
 *
 * Callers (SP-M3b) must call it exactly once per line, inside the transaction
 * that marks the order paid and only when that run-once status flip succeeded.
 * It is not a full replay guard on its own: a line that already accrued is left
 * alone, but a blocked or zero result posts nothing to the ledger, so a second
 * call would check the line again with today's rules, write another audit row,
 * and could accrue.
 */
export async function accrueLineCommission(tx: Prisma.TransactionClient, input: LineCommissionInput, now: Date = new Date()): Promise<LineCommissionResult> {
  const journalId = commissionJournalId(input.lineId);
  // Look first: the rule may have changed since. Only an accrued line is
  // remembered this way. Blocked and zero lines are evaluated again.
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

/** The statuses each admin action may start from. */
const CHANGE_FROM = {
  approve: ["PENDING", "ON_HOLD"],
  hold: ["PENDING", "APPROVED"],
  release: ["ON_HOLD"],
  reverse: ["PENDING", "ON_HOLD", "APPROVED"],
} satisfies Record<string, CommissionLedgerStatus[]>;

export type MarketCommissionAction = keyof typeof CHANGE_FROM;

/**
 * Everything that changes a marketplace commission takes this lock first, the same one the
 * accrual uses. Without it a refund and an admin can both see it as still owed and both
 * take it back. Read the row again after it.
 */
async function lockCommission(tx: Prisma.TransactionClient, commissionLedgerId: string): Promise<void> {
  const row = await tx.commissionLedger.findUnique({ where: { id: commissionLedgerId }, select: { sourceType: true, sourceRef: true } });
  if (row?.sourceType === MARKET_COMMISSION_SOURCE && row.sourceRef) await lockJournal(tx, commissionJournalId(row.sourceRef));
}

/** Updates the mirror row only if its status still allows it, so a concurrent change is never overwritten. */
async function moveMirror(tx: Prisma.TransactionClient, id: string, from: CommissionLedgerStatus[], data: Prisma.CommissionLedgerUpdateManyMutationInput): Promise<void> {
  const { count } = await tx.commissionLedger.updateMany({ where: { id, status: { in: from } }, data });
  if (count !== 1) throw new MarketRuleError("commission_changed", "This commission changed while it was being checked. Reload and try again.");
}

async function loadAccrual(tx: Prisma.TransactionClient, lineId: string | null) {
  const accrual = lineId
    ? await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(lineId), account: "COMMISSION_PAYABLE" } })
    : null;
  // Without the original entry there is no way to tell who the seller was or what is owed.
  if (!lineId || !accrual?.sellerId) {
    throw new MarketRuleError("commission_unverifiable", "This marketplace commission has no matching ledger entry, so it can't be changed.");
  }
  return { ...accrual, lineId, sellerId: accrual.sellerId };
}

/**
 * Posts the compensating journal for whatever is still owed on this line, in
 * case a refund already took some back. Returns the amount reversed. Call it
 * after moveMirror(), in the same transaction.
 */
async function reverseOwed(tx: Prisma.TransactionClient, accrual: Awaited<ReturnType<typeof loadAccrual>>, suffix: "blocked" | "reversed", actor: MarketActor | "system"): Promise<number> {
  const { lineId } = accrual;
  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: { lineId, account: "COMMISSION_PAYABLE" }, _sum: { amountCents: true } });
  const owedCents = -(_sum.amountCents ?? 0);
  if (owedCents <= 0) return 0;
  const shared = {
    type: "COMMISSION_REVERSAL" as const,
    sellerId: accrual.sellerId, affiliateId: accrual.affiliateId,
    orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId,
  };
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId: commissionJournalId(lineId) + ":" + suffix,
    simulated: accrual.simulated,
    entries: [
      { ...shared, account: "COMMISSION_PAYABLE", amountCents: owedCents },
      { ...shared, account: "PLATFORM_REVENUE", amountCents: -owedCents },
    ],
  });
  return owedCents;
}

export interface CommissionRefund {
  lineId: string;
  refundId: string;
  /** This refund's share of the commission. Never more than is still owed on the line is taken. */
  amountCents: number;
}

/** CommissionLedger.sourceType for what a refund takes back from a commission that was already paid. */
export const COMMISSION_REVERSAL_SOURCE = "REVERSAL";

/** True for the rows made below. An admin can add a "REVERSAL" by hand too, for other commissions, and those stay theirs to change. */
export const isRefundReversal = (row: { sourceType: string; sourceRef: string | null }): boolean =>
  row.sourceType === COMMISSION_REVERSAL_SOURCE && /:mrf_[0-9a-f]+$/.test(row.sourceRef ?? "");

/**
 * Takes back a line's commission in step with a refund. A commission nobody has paid
 * yet is lowered, or reversed when nothing is left of it. One that was paid stays as it
 * was, and a negative row takes it out of the affiliate's next payment. Returns the
 * cents taken back. Doing it again for the same refund changes nothing.
 */
export async function reverseLineCommission(tx: Prisma.TransactionClient, a: CommissionRefund, actor: MarketActor | "system" = "system", now: Date = new Date()): Promise<number> {
  const journalId = commissionJournalId(a.lineId) + ":refund:" + a.refundId;
  await lockJournal(tx, commissionJournalId(a.lineId));
  await lockJournal(tx, journalId);
  if (await tx.marketLedgerEntry.findFirst({ where: { journalId }, select: { id: true } })) return 0;
  const accrual = await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(a.lineId), account: "COMMISSION_PAYABLE" } });
  if (!accrual) return 0;
  // Paying a commission posts to this account too, so only what was earned and taken back counts here.
  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: { lineId: a.lineId, account: "COMMISSION_PAYABLE", type: { in: ["COMMISSION_ACCRUAL", "COMMISSION_REVERSAL"] } }, _sum: { amountCents: true } });
  const leftCents = -(_sum.amountCents ?? 0);
  const cents = Math.min(a.amountCents, leftCents);
  if (cents <= 0) return 0;

  const shared = { type: "COMMISSION_REVERSAL" as const, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId: a.lineId };
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId, simulated: accrual.simulated,
    entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: cents }, { ...shared, account: "PLATFORM_REVENUE", amountCents: -cents }],
  });

  const mirror = await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: a.lineId } });
  let outcome: "lowered" | "reversed" | "negative_row" | "row_closed" | "no_row" = "no_row";
  if (mirror) {
    const note = "$" + centsToDecimal(cents) + " taken back after refund " + a.refundId + ".";
    const { count } = await tx.commissionLedger.updateMany({
      where: { id: mirror.id, status: { in: ["PENDING", "ON_HOLD", "APPROVED"] } },
      data: cents === leftCents
        ? { status: "REVERSED", reversedAt: now, reversedBy: actor === "system" ? "system:market" : actor.id ?? null, reversalReason: "The order was refunded." }
        : { commissionAmount: centsToDecimal(leftCents - cents), notes: mirror.notes ? mirror.notes + "\n" + note : note },
    });
    if (count === 1) outcome = cents === leftCents ? "reversed" : "lowered";
    // Only money the affiliate already has comes out of their next payment.
    else outcome = (await tx.commissionLedger.findUniqueOrThrow({ where: { id: mirror.id }, select: { status: true } })).status === "PAID" ? "negative_row" : "row_closed";
    if (outcome === "negative_row") {
      await tx.commissionLedger.create({
        data: {
          affiliateId: mirror.affiliateId, sourceType: COMMISSION_REVERSAL_SOURCE, sourceRef: a.lineId + ":" + a.refundId, status: "APPROVED", approvedAt: now,
          description: (accrual.simulated ? "[Simulated] " : "") + "Refund on a marketplace sale that was already paid out",
          grossAmount: "0.00", commissionRate: mirror.commissionRate, commissionAmount: centsToDecimal(-cents),
        },
      });
    }
  }
  await marketAuditTx(tx, "market.commission.refunded", {
    actor, resource: "MarketOrderLine", resourceId: a.lineId,
    metadata: { refundId: a.refundId, commissionCents: cents, leftCents: leftCents - cents, outcome, commissionLedgerId: mirror?.id ?? null, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, simulated: accrual.simulated },
  });
  return cents;
}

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
  await lockCommission(tx, commissionLedgerId);
  const mirror = await tx.commissionLedger.findUnique({
    where: { id: commissionLedgerId },
    select: { sourceType: true, sourceRef: true, affiliate: { select: { userId: true, stripeConnectId: true } } },
  });
  if (!mirror || mirror.sourceType !== MARKET_COMMISSION_SOURCE) return { ok: true };

  const accrual = await loadAccrual(tx, mirror.sourceRef);
  const seller = await loadGuardSeller(tx, accrual.sellerId);
  const reason = selfDealingReason({ affiliateUserId: mirror.affiliate.userId, affiliateStripeConnectId: mirror.affiliate.stripeConnectId }, seller);
  if (!reason) return { ok: true };

  await moveMirror(tx, commissionLedgerId, CHANGE_FROM.approve, {
    status: "REVERSED",
    reversedAt: now,
    reversedBy: actor === "system" ? "system:market" : actor.id ?? null,
    reversalReason: "Self-commission: " + reason,
  });
  const reversedCents = await reverseOwed(tx, accrual, "blocked", actor);
  await marketAuditTx(tx, "market.commission.blocked", {
    actor,
    resource: "CommissionLedger",
    resourceId: commissionLedgerId,
    metadata: { reason, stage: "approval", reversedCents, lineId: accrual.lineId, sellerId: accrual.sellerId, simulated: accrual.simulated },
  });
  return { ok: false, reason };
}

/**
 * One admin action on a marketplace commission. The approval check, the status
 * change and any ledger journal all happen in the caller's transaction, which
 * must be committed when this returns `ok: false`: the commission was reversed.
 * Paying one is payMarketCommission().
 */
export async function changeMarketCommission(
  tx: Prisma.TransactionClient,
  commissionLedgerId: string,
  action: MarketCommissionAction,
  data: Prisma.CommissionLedgerUpdateManyMutationInput,
  actor: MarketActor | "system",
): Promise<ApprovalCheck> {
  await lockCommission(tx, commissionLedgerId);
  if (action === "approve") {
    const check = await recheckCommissionForApproval(tx, commissionLedgerId, actor);
    if (!check.ok) return check;
  }
  if (action !== "reverse") {
    await moveMirror(tx, commissionLedgerId, CHANGE_FROM[action], data);
    return { ok: true };
  }

  const mirror = await tx.commissionLedger.findUnique({ where: { id: commissionLedgerId }, select: { sourceRef: true } });
  const accrual = await loadAccrual(tx, mirror?.sourceRef ?? null);
  await moveMirror(tx, commissionLedgerId, CHANGE_FROM.reverse, data);
  const reversedCents = await reverseOwed(tx, accrual, "reversed", actor);
  await marketAuditTx(tx, "market.commission.reversed", {
    actor,
    resource: "CommissionLedger",
    resourceId: commissionLedgerId,
    metadata: { reversedCents, lineId: accrual.lineId, sellerId: accrual.sellerId, simulated: accrual.simulated },
  });
  return { ok: true };
}

export const MAX_PAYMENT_REFERENCE = 200;

export interface CommissionPayment {
  /** How it was paid: a check number, a transfer id or a note. */
  reference: string;
  payoutBatchId?: string | null;
  notes?: string | null;
}

export type CommissionPayResult =
  /** `replayed`: it was already paid with this same reference, and nothing changed. */
  | { ok: true; paidCents: number; replayed: boolean }
  | { ok: false; reason: SelfDealingReason };

/**
 * Records that an affiliate was paid by hand, outside Stripe. No money moves here. It takes
 * the same lock as a refund and an admin's reversal, so only one of them can have the
 * commission as it was. Like changeMarketCommission(), commit when this returns `ok: false`:
 * nothing was paid, and the audit log says why.
 */
export async function payMarketCommission(
  tx: Prisma.TransactionClient,
  commissionLedgerId: string,
  payment: CommissionPayment,
  actor: MarketActor,
  now: Date = new Date(),
): Promise<CommissionPayResult> {
  const reference = maskText(payment.reference.trim());
  if (reference === "" || reference.length > MAX_PAYMENT_REFERENCE) {
    throw new MarketRuleError("payment_reference_needed", "Add a payment reference, such as the check number or transfer id. It can be up to " + MAX_PAYMENT_REFERENCE + " characters.", 400);
  }
  await lockCommission(tx, commissionLedgerId);
  const mirror = await tx.commissionLedger.findUnique({
    where: { id: commissionLedgerId },
    select: { status: true, sourceType: true, sourceRef: true, commissionAmount: true, notes: true, affiliate: { select: { userId: true, stripeConnectId: true, status: true } } },
  });
  if (!mirror || mirror.sourceType !== MARKET_COMMISSION_SOURCE) throw new MarketRuleError("not_found", "That marketplace commission doesn't exist.", 404);
  const accrual = await loadAccrual(tx, mirror.sourceRef);
  const journalId = commissionJournalId(accrual.lineId) + ":paid";

  if (mirror.status === "PAID") {
    const paid = await tx.marketLedgerEntry.findFirst({ where: { journalId, account: "COMMISSION_PAYABLE" }, select: { amountCents: true, memo: true } });
    if (paid && paid.memo === reference) return { ok: true, paidCents: paid.amountCents, replayed: true };
    throw new MarketRuleError("already_paid", "This commission is already marked as paid.");
  }
  if (mirror.status !== "APPROVED") throw new MarketRuleError("not_approved", "Only an approved commission can be marked as paid. Reload the page to see where this one is.");
  if (mirror.affiliate.status !== "ACTIVE") throw new MarketRuleError("affiliate_not_active", "This affiliate isn't active, so the commission can't be paid. Make them active first.");

  const facts = { lineId: accrual.lineId, orderId: accrual.orderId, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, simulated: accrual.simulated };
  const reason = selfDealingReason({ affiliateUserId: mirror.affiliate.userId, affiliateStripeConnectId: mirror.affiliate.stripeConnectId }, await loadGuardSeller(tx, accrual.sellerId));
  if (reason) {
    await marketAuditTx(tx, "market.commission.blocked", { actor, resource: "CommissionLedger", resourceId: commissionLedgerId, metadata: { ...facts, reason, stage: "payment", reversedCents: 0 } });
    return { ok: false, reason };
  }

  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: { lineId: accrual.lineId, account: "COMMISSION_PAYABLE" }, _sum: { amountCents: true } });
  const owedCents = -(_sum.amountCents ?? 0);
  // The admin pays what the row says, so it has to be what the ledger says too.
  if (owedCents <= 0 || centsToDecimal(owedCents) !== mirror.commissionAmount.toFixed(2)) {
    throw new MarketRuleError("commission_mismatch", "This commission's amount doesn't match the marketplace ledger, so it can't be paid until someone has looked into it.");
  }

  const notes = [mirror.notes, payment.notes?.trim()].filter(Boolean).join("\n") || null;
  await moveMirror(tx, commissionLedgerId, ["APPROVED"], { status: "PAID", paidAt: now, payoutBatchId: payment.payoutBatchId ?? null, notes });
  const shared = { type: "COMMISSION_PAYOUT" as const, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId: accrual.lineId, memo: reference };
  // Not PLATFORM_CASH: that account is FNO's Stripe balance, and this money never touched it.
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId, simulated: accrual.simulated,
    entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: owedCents }, { ...shared, account: "EXTERNAL_PAYMENTS", amountCents: -owedCents }],
  });
  await marketAuditTx(tx, "market.commission.paid", {
    actor, resource: "CommissionLedger", resourceId: commissionLedgerId,
    metadata: { ...facts, paidCents: owedCents, reference, external: true, payoutBatchId: payment.payoutBatchId ?? null },
  });
  return { ok: true, paidCents: owedCents, replayed: false };
}
