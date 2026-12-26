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
import { proportionKept } from "./money";
import { maskReference } from "./scrub";
import { isRealSeller } from "./seller-rules";

/** CommissionLedger.sourceType for the mirror row. Its sourceRef is the order line id, with TOP_UP after it on a second row. */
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
  /** How much of listCents this payment covers. Less only for a booking's deposit, which earns its share of the commission. */
  collectedCents?: number;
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
const topUpJournalId = (lineId: string): string => "line:" + lineId + ":commissionTopUp";

/** On the mirror row a booking's balance gets when the deposit's commission was already paid out. */
const TOP_UP = ":topUp";
/** The order line behind a mirror row's sourceRef. Line ids have no colon in them. */
const lineIdOf = (sourceRef: string): string => sourceRef.split(":")[0];
/** The journal a mirror row was made for. Whatever later happens to the row is posted under it. */
const rowJournalId = (sourceRef: string): string => (sourceRef.endsWith(TOP_UP) ? topUpJournalId : commissionJournalId)(lineIdOf(sourceRef));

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
  const { listCents, collectedCents = listCents } = input;
  // The share rounds up, so a deposit on a line that earns anything always earns something, and the top-up adds the exact rest.
  const commissionCents = collectedCents === listCents ? decision.commissionCents : decision.commissionCents - proportionKept(decision.commissionCents, listCents - collectedCents, listCents);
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
      grossAmount: centsToDecimal(collectedCents),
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

export type TopUpResult =
  | { status: "accrued"; commissionCents: number; commissionLedgerId: string }
  | { status: "already_accrued"; commissionCents: number }
  | { status: "blocked"; reason: SelfDealingReason | "AFFILIATE_NOT_ACTIVE" }
  /** The deposit earned nothing, or the deposit was the whole price, or an admin or a refund took all of it back. */
  | { status: "nothing_due" };

/**
 * For SP-M4c, once a booking's balance is paid, in the transaction that records it. Adds the commission on the full
 * price less what the deposit already earned, so the two make exactly what one full payment would have. It uses the
 * rate the deposit earned at, and checks again that the affiliate isn't tied to the seller. The deposit's row is
 * raised. If that one was already paid out, the rest gets a row of its own. Doing it twice changes nothing.
 */
export async function accrueCommissionTopUp(tx: Prisma.TransactionClient, input: Omit<LineCommissionInput, "collectedCents">, now: Date = new Date()): Promise<TopUpResult> {
  const { lineId } = input;
  const journalId = topUpJournalId(lineId);
  // The same lock as every other change to this line's commission.
  await lockJournal(tx, commissionJournalId(lineId));
  const posted = await tx.marketLedgerEntry.findFirst({ where: { journalId, account: "COMMISSION_PAYABLE" }, select: { amountCents: true } });
  if (posted) return { status: "already_accrued", commissionCents: -posted.amountCents };
  const deposit = await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(lineId), account: "COMMISSION_PAYABLE" }, select: { amountCents: true, affiliateId: true } });
  const mirror = deposit && (await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: lineId } }));
  const open: CommissionLedgerStatus[] = ["PENDING", "ON_HOLD", "APPROVED"];
  if (!deposit || !mirror || deposit.affiliateId !== input.affiliateId || (mirror.status !== "PAID" && !open.includes(mirror.status))) return { status: "nothing_due" };

  const facts = { orderId: input.orderId, sellerId: input.sellerId, affiliateId: input.affiliateId, simulated: input.simulated };
  const audit = (action: string, metadata: Record<string, unknown>) => marketAuditTx(tx, action, { actor: "system", resource: "MarketOrderLine", resourceId: lineId, metadata: { ...metadata, ...facts } });
  const context = await loadCommissionContext(tx, input);
  const reason = context.affiliate ? selfDealingReason(context.affiliate, context.seller) : "AFFILIATE_NOT_ACTIVE";
  if (reason || !context.affiliate) {
    await audit("market.commission.blocked", { reason, stage: "top_up" });
    return { status: "blocked", reason: reason ?? "AFFILIATE_NOT_ACTIVE" };
  }
  const rateBps = rateToBps(String(mirror.commissionRate)) ?? 0;
  const full = evaluateCommission({
    ...context.affiliate, buyerUserId: input.buyerUserId, seller: context.seller, rule: { type: "PERCENTAGE", rateBps },
    feeCents: input.feeCents, listCents: input.listCents, terms: { commissionCapBps: input.commissionCapBps },
  });
  const commissionCents = full.commissionCents + deposit.amountCents; // the deposit's entry is a credit, below zero
  if (commissionCents <= 0) return { status: "nothing_due" };

  const shared = { type: "COMMISSION_ACCRUAL" as const, sellerId: input.sellerId, affiliateId: input.affiliateId, orderId: input.orderId, subOrderId: input.subOrderId, lineId };
  await postJournalWith(txLedgerStore(tx, "system"), {
    journalId, simulated: input.simulated,
    entries: [{ ...shared, account: "PLATFORM_REVENUE", amountCents: commissionCents }, { ...shared, account: "COMMISSION_PAYABLE", amountCents: -commissionCents }],
  });
  let commissionLedgerId = mirror.id;
  if (mirror.status === "PAID") {
    const pendingUntil = context.pendingDays > 0 ? new Date(now.getTime() + context.pendingDays * DAY_MS) : null;
    ({ id: commissionLedgerId } = await tx.commissionLedger.create({
      data: {
        affiliateId: input.affiliateId, sourceType: MARKET_COMMISSION_SOURCE, sourceRef: lineId + TOP_UP,
        description: (mirror.description ?? "Marketplace sale") + ", balance paid",
        grossAmount: centsToDecimal(input.listCents - toCents(mirror.grossAmount)), commissionRate: mirror.commissionRate, commissionAmount: centsToDecimal(commissionCents),
        status: pendingUntil ? "PENDING" : "APPROVED", pendingUntil, ...(pendingUntil ? {} : { approvedAt: now }),
      },
      select: { id: true },
    }));
  } else {
    // A refund may have lowered the row, so add to what it says now.
    await moveMirror(tx, mirror.id, open, { commissionAmount: { increment: centsToDecimal(commissionCents) }, grossAmount: centsToDecimal(input.listCents) });
  }
  await tx.marketOrderLine.update({ where: { id: lineId }, data: { commissionCents: { increment: commissionCents } } });
  await tx.marketSubOrder.update({ where: { id: input.subOrderId }, data: { commissionCents: { increment: commissionCents } } });
  await audit("market.commission.topped_up", { commissionCents, rateBps, commissionLedgerId, newRow: mirror.status === "PAID" });
  return { status: "accrued", commissionCents, commissionLedgerId };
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
  if (row?.sourceType === MARKET_COMMISSION_SOURCE && row.sourceRef) await lockJournal(tx, commissionJournalId(lineIdOf(row.sourceRef)));
}

/** Updates the mirror row only if its status still allows it, so a concurrent change is never overwritten. */
async function moveMirror(tx: Prisma.TransactionClient, id: string, from: CommissionLedgerStatus[], data: Prisma.CommissionLedgerUpdateManyMutationInput): Promise<void> {
  const { count } = await tx.commissionLedger.updateMany({ where: { id, status: { in: from } }, data });
  if (count !== 1) throw new MarketRuleError("commission_changed", "This commission changed while it was being checked. Reload and try again.");
}

async function loadAccrual(tx: Prisma.TransactionClient, sourceRef: string | null) {
  const accrual = sourceRef
    ? await tx.marketLedgerEntry.findFirst({ where: { journalId: rowJournalId(sourceRef), account: "COMMISSION_PAYABLE" } })
    : null;
  // Without the original entry there is no way to tell who the seller was or what is owed.
  if (!sourceRef || !accrual?.sellerId) {
    throw new MarketRuleError("commission_unverifiable", "This marketplace commission has no matching ledger entry, so it can't be changed.");
  }
  return { ...accrual, sourceRef, lineId: lineIdOf(sourceRef), sellerId: accrual.sellerId };
}

/** Which of a line's ledger entries belong to one row. All of them, unless the balance got a row of its own. */
async function rowEntries(tx: Prisma.TransactionClient, sourceRef: string): Promise<Prisma.MarketLedgerEntryWhereInput> {
  const lineId = lineIdOf(sourceRef);
  const base = { lineId, account: "COMMISSION_PAYABLE" as const };
  const topUp = { journalId: { startsWith: topUpJournalId(lineId) } };
  if (sourceRef.endsWith(TOP_UP)) return { ...base, ...topUp };
  const second = await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: lineId + TOP_UP }, select: { id: true } });
  return second ? { ...base, NOT: topUp } : base;
}

/**
 * Posts the compensating journal for whatever is still owed on this row, in
 * case a refund already took some back. Returns the amount reversed. Call it
 * after moveMirror(), in the same transaction.
 */
async function reverseOwed(tx: Prisma.TransactionClient, accrual: Awaited<ReturnType<typeof loadAccrual>>, suffix: "blocked" | "reversed", actor: MarketActor | "system"): Promise<number> {
  const { lineId } = accrual;
  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: await rowEntries(tx, accrual.sourceRef), _sum: { amountCents: true } });
  const owedCents = -(_sum.amountCents ?? 0);
  if (owedCents <= 0) return 0;
  const shared = {
    type: "COMMISSION_REVERSAL" as const,
    sellerId: accrual.sellerId, affiliateId: accrual.affiliateId,
    orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId,
  };
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId: accrual.journalId + ":" + suffix,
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
  /** The refund, or the chargeback we lost. */
  refundId: string;
  /** This refund's share of the commission. Never more than is still owed on the line is taken. */
  amountCents: number;
}

/** CommissionLedger.sourceType for what a refund takes back from a commission that was already paid. */
export const COMMISSION_REVERSAL_SOURCE = "REVERSAL";

/** True for the rows made below. An admin can add a "REVERSAL" by hand too, for other commissions, and those stay theirs to change. */
export const isRefundReversal = (row: { sourceType: string; sourceRef: string | null }): boolean =>
  row.sourceType === COMMISSION_REVERSAL_SOURCE && /:(mrf|mcb)_[0-9a-f]+$/.test(row.sourceRef ?? "");

const isChargebackId = (id: string) => id.startsWith("mcb_");
const LOST_DISPUTE = "The buyer's bank took the payment back.";

/**
 * Takes back a line's commission in step with a refund or a lost dispute. A commission nobody has paid
 * yet is lowered, or reversed when nothing is left of it. One that was paid stays as it
 * was, and a negative row takes it out of the affiliate's next payment. Returns the
 * cents taken back. Doing it again for the same refund changes nothing.
 */
export async function reverseLineCommission(tx: Prisma.TransactionClient, a: CommissionRefund, actor: MarketActor | "system" = "system", now: Date = new Date()): Promise<number> {
  const { lineId, refundId } = a;
  await lockJournal(tx, commissionJournalId(lineId));
  if (await tx.marketLedgerEntry.findFirst({ where: { journalId: { in: [commissionJournalId(lineId) + ":refund:" + refundId, topUpJournalId(lineId) + ":refund:" + refundId] } }, select: { id: true } })) return 0;
  const accrual = await tx.marketLedgerEntry.findFirst({ where: { journalId: commissionJournalId(lineId), account: "COMMISSION_PAYABLE" } });
  if (!accrual) return 0;
  // A booking whose deposit commission was paid out before its balance came in has a row for each. The later one goes first.
  const second = await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: lineId + TOP_UP }, select: { id: true } });
  let taken = 0;
  for (const ref of second ? [lineId + TOP_UP, lineId] : [lineId]) {
    // Paying a commission posts to this account too, so only what was earned and taken back counts here.
    const { _sum } = await tx.marketLedgerEntry.aggregate({ where: { ...(await rowEntries(tx, ref)), type: { in: ["COMMISSION_ACCRUAL", "COMMISSION_REVERSAL"] } }, _sum: { amountCents: true } });
    const leftCents = -(_sum.amountCents ?? 0);
    taken += await reverseRow(tx, { ref, refundId, leftCents, cents: Math.min(a.amountCents - taken, leftCents), accrual }, actor, now);
  }
  return taken;
}

type Entry = Prisma.MarketLedgerEntryGetPayload<object>;

/** One row's side of the above. `leftCents` is what that row had earned and not given back. */
async function reverseRow(tx: Prisma.TransactionClient, a: { ref: string; refundId: string; cents: number; leftCents: number; accrual: Entry }, actor: MarketActor | "system", now: Date): Promise<number> {
  const { ref, cents, leftCents, accrual, refundId } = a;
  if (cents <= 0) return 0;
  const lineId = lineIdOf(ref);
  const shared = { type: "COMMISSION_REVERSAL" as const, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId };
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId: rowJournalId(ref) + ":refund:" + refundId, simulated: accrual.simulated,
    entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: cents }, { ...shared, account: "PLATFORM_REVENUE", amountCents: -cents }],
  });

  const mirror = await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: ref } });
  let outcome: "lowered" | "reversed" | "negative_row" | "row_closed" | "no_row" = "no_row";
  if (mirror) {
    const disputed = isChargebackId(refundId);
    const note = "$" + centsToDecimal(cents) + " taken back after " + (disputed ? "lost dispute " : "refund ") + refundId + ".";
    const { count } = await tx.commissionLedger.updateMany({
      where: { id: mirror.id, status: { in: ["PENDING", "ON_HOLD", "APPROVED"] } },
      data: cents === leftCents
        ? { status: "REVERSED", reversedAt: now, reversedBy: actor === "system" ? "system:market" : actor.id ?? null, reversalReason: disputed ? LOST_DISPUTE : "The order was refunded." }
        : { commissionAmount: centsToDecimal(leftCents - cents), notes: mirror.notes ? mirror.notes + "\n" + note : note },
    });
    if (count === 1) outcome = cents === leftCents ? "reversed" : "lowered";
    // Only money the affiliate already has comes out of their next payment.
    else outcome = (await tx.commissionLedger.findUniqueOrThrow({ where: { id: mirror.id }, select: { status: true } })).status === "PAID" ? "negative_row" : "row_closed";
    if (outcome === "negative_row") {
      await tx.commissionLedger.create({
        data: {
          affiliateId: mirror.affiliateId, sourceType: COMMISSION_REVERSAL_SOURCE, sourceRef: ref + ":" + refundId, status: "APPROVED", approvedAt: now,
          description: (accrual.simulated ? "[Simulated] " : "") + (disputed ? "Lost bank dispute" : "Refund") + " on a marketplace sale that was already paid out",
          grossAmount: "0.00", commissionRate: mirror.commissionRate, commissionAmount: centsToDecimal(-cents),
        },
      });
    }
  }
  await marketAuditTx(tx, "market.commission.refunded", {
    actor, resource: "MarketOrderLine", resourceId: lineId,
    metadata: { refundId, commissionCents: cents, leftCents: leftCents - cents, outcome, commissionLedgerId: mirror?.id ?? null, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, simulated: accrual.simulated },
  });
  return cents;
}

/**
 * Gives a line's commission back after a dispute we had lost was won after all. The entry that took
 * it stays, and a second one undoes it. "unclear" means somebody changed or paid the affiliate's
 * side since, so nothing was moved and an admin has to look. Doing it again changes nothing.
 */
export async function restoreLineCommission(tx: Prisma.TransactionClient, a: { lineId: string; chargebackId: string }, actor: MarketActor | "system" = "system"): Promise<Restored> {
  await lockJournal(tx, commissionJournalId(a.lineId));
  // A booking can have a row for its deposit and one for its balance.
  const both = [await restoreRow(tx, { ...a, ref: a.lineId }, actor), await restoreRow(tx, { ...a, ref: a.lineId + TOP_UP }, actor)];
  return both.find((r) => r === "unclear") ?? both.find((r) => r === "restored") ?? "nothing";
}

type Restored = "restored" | "nothing" | "unclear";

async function restoreRow(tx: Prisma.TransactionClient, a: { ref: string; lineId: string; chargebackId: string }, actor: MarketActor | "system"): Promise<Restored> {
  const takenId = rowJournalId(a.ref) + ":refund:" + a.chargebackId;
  const journalId = takenId + ":restored";
  await lockJournal(tx, journalId);
  const taken = await tx.marketLedgerEntry.findFirst({ where: { journalId: takenId, account: "COMMISSION_PAYABLE" } });
  if (!taken || (await tx.marketLedgerEntry.findFirst({ where: { journalId }, select: { id: true } }))) return "nothing";
  const cents = taken.amountCents;
  const negative = await tx.commissionLedger.findFirst({ where: { sourceType: COMMISSION_REVERSAL_SOURCE, sourceRef: a.ref + ":" + a.chargebackId } });
  const mirror = await tx.commissionLedger.findFirst({ where: { sourceType: MARKET_COMMISSION_SOURCE, sourceRef: a.ref } });
  const note = "$" + centsToDecimal(cents) + " given back: dispute " + a.chargebackId + " was won after all.";
  const notes = (before: string | null) => (before ? before + "\n" + note : note);
  let done = 0;
  if (negative) {
    ({ count: done } = await tx.commissionLedger.updateMany({ where: { id: negative.id, status: { in: ["PENDING", "ON_HOLD", "APPROVED"] } }, data: { status: "REVERSED", reversedAt: new Date(), reversedBy: actor === "system" ? "system:market" : actor.id ?? null, reversalReason: "The dispute was won after all." } }));
  } else if (mirror?.status === "REVERSED" && mirror.reversalReason === LOST_DISPUTE) {
    // It waits for approval again, whatever it was before.
    ({ count: done } = await tx.commissionLedger.updateMany({ where: { id: mirror.id, status: "REVERSED" }, data: { status: "PENDING", commissionAmount: centsToDecimal(cents), reversedAt: null, reversedBy: null, reversalReason: null, notes: notes(mirror.notes) } }));
  } else if (mirror) {
    ({ count: done } = await tx.commissionLedger.updateMany({ where: { id: mirror.id, status: { in: ["PENDING", "ON_HOLD", "APPROVED"] } }, data: { commissionAmount: { increment: centsToDecimal(cents) }, notes: notes(mirror.notes) } }));
  }
  if (done > 0) {
    const shared = { type: "COMMISSION_REVERSAL" as const, sellerId: taken.sellerId, affiliateId: taken.affiliateId, orderId: taken.orderId, subOrderId: taken.subOrderId, lineId: a.lineId };
    await postJournalWith(txLedgerStore(tx, actor), {
      journalId, simulated: taken.simulated,
      entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: 0 - cents }, { ...shared, account: "PLATFORM_REVENUE", amountCents: cents }],
    });
  }
  const outcome = done > 0 ? "restored" as const : "unclear" as const;
  await marketAuditTx(tx, "market.commission.restored", { actor, resource: "MarketOrderLine", resourceId: a.lineId, metadata: { chargebackId: a.chargebackId, commissionCents: cents, outcome, commissionLedgerId: mirror?.id ?? null, sellerId: taken.sellerId, affiliateId: taken.affiliateId, simulated: taken.simulated } });
  return outcome;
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

function checkReference(text: string): string {
  const reference = maskReference(text.trim());
  if (reference === "" || reference.length > MAX_PAYMENT_REFERENCE) {
    throw new MarketRuleError("payment_reference_needed", "Add a payment reference, such as the check number or transfer id. It can be up to " + MAX_PAYMENT_REFERENCE + " characters.", 400);
  }
  return reference;
}

const mismatch = () => new MarketRuleError("commission_mismatch", "This commission's amount doesn't match the marketplace ledger, so it can't be paid until someone has looked into it.");

/**
 * Everything that has to be true before a commission is paid. The caller holds its lock. When
 * this returns `ok: false` the only thing written is an audit entry saying why.
 */
async function checkPayable(tx: Prisma.TransactionClient, id: string, actor: MarketActor) {
  const mirror = await tx.commissionLedger.findUniqueOrThrow({
    where: { id },
    select: { status: true, sourceRef: true, commissionAmount: true, notes: true, affiliate: { select: { userId: true, stripeConnectId: true, status: true } } },
  });
  const accrual = await loadAccrual(tx, mirror.sourceRef);
  if (mirror.status !== "APPROVED") throw new MarketRuleError("not_approved", "Only an approved commission can be marked as paid. Reload the page to see where this one is.");
  if (mirror.affiliate.status !== "ACTIVE") throw new MarketRuleError("affiliate_not_active", "This affiliate isn't active, so the commission can't be paid. Make them active first.");

  const facts = { lineId: accrual.lineId, orderId: accrual.orderId, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, simulated: accrual.simulated };
  const reason = selfDealingReason({ affiliateUserId: mirror.affiliate.userId, affiliateStripeConnectId: mirror.affiliate.stripeConnectId }, await loadGuardSeller(tx, accrual.sellerId));
  if (reason) {
    await marketAuditTx(tx, "market.commission.blocked", { actor, resource: "CommissionLedger", resourceId: id, metadata: { ...facts, reason, stage: "payment", reversedCents: 0 } });
    return { ok: false as const, reason };
  }

  const { _sum } = await tx.marketLedgerEntry.aggregate({ where: await rowEntries(tx, accrual.sourceRef), _sum: { amountCents: true } });
  const owedCents = -(_sum.amountCents ?? 0);
  // The admin pays what the row says, so it has to be what the ledger says too.
  if (owedCents <= 0 || centsToDecimal(owedCents) !== mirror.commissionAmount.toFixed(2)) throw mismatch();
  return { ok: true as const, id, notes: mirror.notes, accrual, facts, owedCents };
}

type Payable = Extract<Awaited<ReturnType<typeof checkPayable>>, { ok: true }>;

async function recordPaid(tx: Prisma.TransactionClient, p: Payable, payment: CommissionPayment, actor: MarketActor, now: Date): Promise<void> {
  const { accrual, owedCents } = p;
  const notes = [p.notes, payment.notes?.trim()].filter(Boolean).join("\n") || null;
  await moveMirror(tx, p.id, ["APPROVED"], { status: "PAID", paidAt: now, payoutBatchId: payment.payoutBatchId ?? null, notes });
  const shared = { type: "COMMISSION_PAYOUT" as const, sellerId: accrual.sellerId, affiliateId: accrual.affiliateId, orderId: accrual.orderId, subOrderId: accrual.subOrderId, lineId: accrual.lineId, memo: payment.reference };
  // Not PLATFORM_CASH: that account is FNO's Stripe balance, and this money never touched it.
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId: accrual.journalId + ":paid", simulated: accrual.simulated,
    entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: owedCents }, { ...shared, account: "EXTERNAL_PAYMENTS", amountCents: -owedCents }],
  });
  await marketAuditTx(tx, "market.commission.paid", {
    actor, resource: "CommissionLedger", resourceId: p.id,
    metadata: { ...p.facts, paidCents: owedCents, reference: payment.reference, external: true, payoutBatchId: payment.payoutBatchId ?? null },
  });
}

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
  const reference = checkReference(payment.reference);
  await lockCommission(tx, commissionLedgerId);
  const mirror = await tx.commissionLedger.findUnique({ where: { id: commissionLedgerId }, select: { status: true, sourceType: true, sourceRef: true } });
  if (!mirror || mirror.sourceType !== MARKET_COMMISSION_SOURCE) throw new MarketRuleError("not_found", "That marketplace commission doesn't exist.", 404);
  if (mirror.status === "PAID") {
    const paid = await tx.marketLedgerEntry.findFirst({ where: { journalId: rowJournalId(mirror.sourceRef ?? "") + ":paid", account: "COMMISSION_PAYABLE" }, select: { amountCents: true, memo: true } });
    if (paid && paid.memo === reference) return { ok: true, paidCents: paid.amountCents, replayed: true };
    throw new MarketRuleError("already_paid", "This commission is already marked as paid.");
  }
  const check = await checkPayable(tx, commissionLedgerId, actor);
  if (!check.ok) return check;
  await recordPaid(tx, check, { ...payment, reference }, actor, now);
  return { ok: true, paidCents: check.owedCents, replayed: false };
}

/** "<row's sourceRef>:<refundId>", as reverseLineCommission() writes it. */
const reversalJournalId = (sourceRef: string): string => {
  const at = sourceRef.lastIndexOf(":");
  return rowJournalId(sourceRef.slice(0, at)) + ":refund:" + sourceRef.slice(at + 1);
};
const lineOf = (row: { sourceType: string; sourceRef: string | null }): string | null =>
  row.sourceRef && (row.sourceType === MARKET_COMMISSION_SOURCE || isRefundReversal(row)) ? lineIdOf(row.sourceRef) : null;

/** Nobody is paid real money for these: a pretend payment, or a sale by a test seller. */
export type NotPayable = "simulated" | "test";
type CommissionReader = Pick<Prisma.TransactionClient, "commissionLedger" | "marketLedgerEntry" | "seller">;

/**
 * Which of these rows "Pay all" leaves out, and why. A refund's row goes with the sale it came
 * from. Sorted the same way as loadCommissionPayable(), so both pages say the same amount is owed.
 */
async function findNotPayable(client: CommissionReader, rows: { id: string; sourceType: string; sourceRef: string | null }[]): Promise<Map<string, NotPayable>> {
  const lines = new Map(rows.flatMap((r) => { const line = lineOf(r); return line ? [[r.id, line] as const] : []; }));
  if (lines.size === 0) return new Map();
  const accruals = await client.marketLedgerEntry.findMany({
    where: { journalId: { in: [...new Set(lines.values())].map(commissionJournalId) }, account: "COMMISSION_PAYABLE" },
    select: { lineId: true, sellerId: true, simulated: true },
  });
  const sellers = await client.seller.findMany({ where: { id: { in: [...new Set(accruals.flatMap((a) => a.sellerId ?? []))] } }, select: { id: true, isTest: true } });
  const testSellers = new Set(sellers.filter((s) => !isRealSeller(s)).map((s) => s.id));
  const byLine = new Map<string | null, NotPayable>();
  for (const a of accruals) {
    if (a.simulated) byLine.set(a.lineId, "simulated");
    else if (a.sellerId && testSellers.has(a.sellerId)) byLine.set(a.lineId, "test");
  }
  return new Map([...lines].flatMap(([id, line]) => { const why = byLine.get(line); return why ? [[id, why] as const] : []; }));
}

/** The approved rows that aren't really owed, by id. For the pages that add up what is. */
export async function loadNotPayable(client: CommissionReader, affiliateId?: string): Promise<Map<string, NotPayable>> {
  const rows = await client.commissionLedger.findMany({
    where: { affiliateId, status: "APPROVED", sourceType: { in: [MARKET_COMMISSION_SOURCE, COMMISSION_REVERSAL_SOURCE] } },
    select: { id: true, sourceType: true, sourceRef: true },
  });
  return findNotPayable(client, rows);
}

const toCents = (amount: Prisma.Decimal): number => Math.round(Number(amount.toFixed(2)) * 100);

/** Closes a refund's negative row, because this payment was smaller by that much. */
async function settleReversal(tx: Prisma.TransactionClient, row: { id: string; sourceRef: string; commissionAmount: Prisma.Decimal }, payment: CommissionPayment, actor: MarketActor, now: Date): Promise<void> {
  const journalId = reversalJournalId(row.sourceRef);
  const taken = await tx.marketLedgerEntry.findFirst({ where: { journalId, account: "COMMISSION_PAYABLE" } });
  const cents = -toCents(row.commissionAmount);
  if (!taken || taken.amountCents !== cents) throw mismatch();
  await moveMirror(tx, row.id, ["APPROVED"], { status: "PAID", paidAt: now, payoutBatchId: payment.payoutBatchId ?? null });
  const shared = { type: "COMMISSION_PAYOUT" as const, sellerId: taken.sellerId, affiliateId: taken.affiliateId, orderId: taken.orderId, subOrderId: taken.subOrderId, lineId: taken.lineId, memo: payment.reference };
  await postJournalWith(txLedgerStore(tx, actor), {
    journalId: journalId + ":settled", simulated: taken.simulated,
    entries: [{ ...shared, account: "COMMISSION_PAYABLE", amountCents: -cents }, { ...shared, account: "EXTERNAL_PAYMENTS", amountCents: cents }],
  });
  await marketAuditTx(tx, "market.commission.refund_settled", {
    actor, resource: "CommissionLedger", resourceId: row.id,
    metadata: { lineId: taken.lineId, orderId: taken.orderId, sellerId: taken.sellerId, affiliateId: taken.affiliateId, simulated: taken.simulated, takenOffCents: cents, reference: payment.reference },
  });
}

export interface AffiliatePayment {
  affiliateId: string;
  /** What the admin saw and paid. If it's something else by now, nothing is recorded. */
  expectedCents: number;
  /** Only needed when some of it is marketplace commission. */
  reference?: string | null;
  payoutBatchId?: string | null;
  /** Marketplace commission can only be paid by a Super Admin. Anyone else pays the rest. */
  includeMarket: boolean;
}

export type AffiliatePayResult = { ok: true; paidCents: number; rowIds: string[] } | { ok: false; reason: SelfDealingReason; description: string | null };

/**
 * Records one payment for everything an affiliate is owed. What refunds took back comes off
 * it, and those negative rows are closed with it so they can't come off again next time.
 * Simulated sales and test sellers' sales are left as they are.
 * All of it happens or none of it. Commit when this returns `ok: false`, as above.
 */
export async function payAffiliateCommissions(tx: Prisma.TransactionClient, a: AffiliatePayment, actor: MarketActor, now: Date = new Date()): Promise<AffiliatePayResult> {
  await lockJournal(tx, "affiliate:" + a.affiliateId + ":pay");
  const approved = { affiliateId: a.affiliateId, status: "APPROVED" as const };
  const seen = await tx.commissionLedger.findMany({ where: approved, select: { id: true, sourceType: true, sourceRef: true } });
  // Always in the same order, so two of these can't wait for each other.
  const lines = [...new Set(seen.map(lineOf).filter((l): l is string => l !== null))].sort();
  for (const lineId of lines) await lockJournal(tx, commissionJournalId(lineId));

  const found = await tx.commissionLedger.findMany({ where: { ...approved, id: { in: seen.map((r) => r.id) } }, orderBy: [{ approvedAt: "asc" }, { id: "asc" }], select: { id: true, sourceType: true, sourceRef: true, commissionAmount: true, description: true } });
  const notPayable = await findNotPayable(tx, found);
  const all = found.filter((r) => !notPayable.has(r.id));
  if (!a.includeMarket && all.some(isRefundReversal)) {
    throw new MarketRuleError("super_admin_only", "A marketplace refund has to come off this payment, and only a Super Admin can record that.", 403);
  }
  const rows = a.includeMarket ? all : all.filter((r) => lineOf(r) === null);
  const paidCents = rows.reduce((sum, r) => sum + toCents(r.commissionAmount), 0);
  if (rows.length === 0) throw new MarketRuleError("nothing_to_pay", "There's nothing left to pay this affiliate. Reload the page to see the latest.");
  if (paidCents <= 0) throw new MarketRuleError("nothing_to_pay", "Refunds took back at least as much as this affiliate is owed, so there's nothing to pay yet. The difference comes off their next payment.");
  if (paidCents !== a.expectedCents) throw new MarketRuleError("amount_changed", "The amount changed while you had this page open, so nothing was recorded. Reload the page and check it.");
  const payment = { reference: rows.some((r) => lineOf(r) !== null) ? checkReference(a.reference ?? "") : maskReference((a.reference ?? "").trim()), payoutBatchId: a.payoutBatchId };

  // Check them all before the first change, so one that can't be paid leaves the rest alone.
  const payable: Payable[] = [];
  for (const r of rows.filter((row) => row.sourceType === MARKET_COMMISSION_SOURCE)) {
    const check = await checkPayable(tx, r.id, actor);
    if (!check.ok) return { ok: false, reason: check.reason, description: r.description };
    payable.push(check);
  }
  for (const p of payable) await recordPaid(tx, p, payment, actor, now);
  for (const r of rows.filter(isRefundReversal)) await settleReversal(tx, { ...r, sourceRef: r.sourceRef! }, payment, actor, now);
  for (const r of rows.filter((row) => lineOf(row) === null)) {
    await moveMirror(tx, r.id, ["APPROVED"], { status: "PAID", paidAt: now, payoutBatchId: a.payoutBatchId ?? null });
    await tx.auditLog.create({
      data: { actorId: actor.id ?? null, actorEmail: actor.email ?? null, action: "commission.paid", resource: "CommissionLedger", resourceId: r.id, metadata: { affiliateId: a.affiliateId, fromStatus: "APPROVED", toStatus: "PAID" } },
    });
  }
  return { ok: true, paidCents, rowIds: rows.map((r) => r.id) };
}
