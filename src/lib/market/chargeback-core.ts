// The rules for chargebacks. Pure: no database and no Stripe, so each one can be tested by itself.
import type { BalanceTransactionInfo } from "./gateway/types";
import type { JournalEntryInput } from "./ledger-core";
import { allocateLargestRemainder } from "./money";
import type { PolicyKey, PolicyValue } from "./policy-core";
import { everythingLeft, planRefund, type RefundablePart, type RefundRequest } from "./refund-core";

export const HOUR_MS = 3_600_000;

// ---- What Stripe's status means ----

export type Stage =
  /** Stripe is waiting for an answer from us. */
  | "respond"
  /** The bank is deciding. */
  | "review"
  | "won"
  | "lost"
  /** An inquiry that ended without becoming a chargeback. */
  | "dropped"
  /** One we don't know. Nothing is decided on it, and an admin looks. */
  | "unknown";

const STAGES: Record<string, Stage> = {
  needs_response: "respond", warning_needs_response: "respond", under_review: "review", warning_under_review: "review", won: "won", lost: "lost", warning_closed: "dropped",
};
export const stageOf = (status: string): Stage => (Object.hasOwn(STAGES, status) ? STAGES[status] : "unknown");
export const isInquiry = (status: string): boolean => status.startsWith("warning_");
/** It ended without a loss. */
export const isInOurFavor = (status: string): boolean => ["won", "dropped"].includes(stageOf(status));
export const isClosed = (status: string): boolean => isInOurFavor(status) || stageOf(status) === "lost";
export const RESPOND_STATUSES = Object.keys(STAGES).filter((s) => STAGES[s] === "respond");
export const CLOSED_STATUSES = Object.keys(STAGES).filter(isClosed);

// ---- The policy it's handled under ----

export const DISPUTE_POLICIES = ["disputes.lossBearer", "disputes.reversalTiming", "disputes.sellerEvidenceHours", "disputes.submitBufferHours"] as const satisfies readonly PolicyKey[];
export type DisputePolicyKey = (typeof DISPUTE_POLICIES)[number];
/** Copied when it opens (G14). Null is one that wasn't set yet: what needs it waits, and takes the first value it's given. */
export type DisputePolicy = Record<DisputePolicyKey, PolicyValue | null>;

/** The seller's time, cut short when Stripe's deadline less our margin comes first. Null keeps seller evidence off. */
export function sellerDueAt(openedAt: Date, evidenceDueAt: Date | null, p: DisputePolicy): Date | null {
  const hours = p["disputes.sellerEvidenceHours"];
  const buffer = p["disputes.submitBufferHours"];
  if (typeof hours !== "number" || typeof buffer !== "number" || evidenceDueAt === null) return null;
  return new Date(Math.min(openedAt.getTime() + hours * HOUR_MS, evidenceDueAt.getTime() - buffer * HOUR_MS));
}

/** Which deadline alerts are due: at the owner's margin, and a day before Stripe's date. */
export function alertsDue(c: { stripeStatus: string; evidenceSubmittedAt: Date | null; evidenceDueAt: Date | null; bufferAlertedAt: Date | null; dueAlertedAt: Date | null }, bufferHours: number | null, now: Date): { buffer: boolean; day: boolean } {
  if (stageOf(c.stripeStatus) !== "respond" || c.evidenceSubmittedAt || !c.evidenceDueAt || c.evidenceDueAt <= now) return { buffer: false, day: false };
  const left = c.evidenceDueAt.getTime() - now.getTime();
  return { buffer: bufferHours !== null && c.bufferAlertedAt === null && left <= bufferHours * HOUR_MS, day: c.dueAlertedAt === null && left <= 24 * HOUR_MS };
}

// ---- Why somebody has to look ----

export type Attention = "allocate" | "policy" | "unknown_status" | "money";

export interface Totals {
  withdrawnCents: number;
  reinstatedCents: number;
  feeCents: number;
}

export function attentionFor(a: { status: string; sellers: number; allocated: boolean; lost: boolean; lateWin: boolean; policy: DisputePolicy; lossBooked: number } & Totals): Attention | null {
  const stage = stageOf(a.status);
  if (stage === "unknown") return "unknown_status";
  const taken = a.withdrawnCents - a.reinstatedCents;
  if (stage === "lost" && !a.lost) {
    if (!a.allocated && a.sellers > 1) return "allocate";
    if (a.policy["disputes.lossBearer"] === null || a.policy["disputes.reversalTiming"] === null) return "policy";
    return taken > 0 ? null : "money";
  }
  if (stage === "lost") return a.lateWin || taken !== a.lossBooked ? "money" : null;
  // Won or dropped, but the bank's money isn't all back yet.
  if (stage === "won" || stage === "dropped") return taken !== 0 || (a.lost && !a.lateWin) ? "money" : null;
  return !a.allocated && a.sellers > 1 && !isInquiry(a.status) ? "allocate" : null;
}

// ---- Who carries it ----

/** Banks call it this when the cardholder says they never made the payment. */
export const isFraud = (reason: string): boolean => reason === "fraudulent";

/** Whether sellers pay for this loss (OD10). Null while the owner hasn't said. */
export function sellerBears(policy: DisputePolicy, reason: string): boolean | null {
  switch (policy["disputes.lossBearer"]) {
    case "seller_all": return true;
    case "platform_all": return false;
    case "seller_goods_platform_fraud": return !isFraud(reason);
    default: return null;
  }
}

/** Everything left of what the buyer paid for one part, with tax. */
export const leftWithTax = (part: RefundablePart): number => planRefund([part], everythingLeft([part])).amountCents;

export interface Share {
  subOrderId: string;
  amountCents: number;
  sellerShareCents: number;
}

/**
 * Splits what the bank took over the sellers, in proportion to what was allocated, so every cent
 * lands somewhere even when the bank took a different amount. A seller never pays more than is
 * left of what the buyer paid them: money already refunded, or lost in an earlier dispute, isn't
 * taken twice.
 */
export function shareLoss(lossCents: number, parts: { subOrderId: string; amountCents: number; leftCents: number }[], bears: boolean): Share[] {
  const weights = parts.map((p) => p.amountCents);
  const amounts = allocateLargestRemainder(lossCents, weights.some((w) => w > 0) ? weights : parts.map(() => 1), parts.map((p) => p.subOrderId));
  return parts.map((p, i) => ({ subOrderId: p.subOrderId, amountCents: amounts[i], sellerShareCents: bears ? Math.min(amounts[i], Math.max(0, p.leftCents)) : 0 }));
}

/** What an admin typed has to cover every seller once and add up to the disputed amount. */
export function checkAllocation(amountCents: number, subOrderIds: string[], wanted: { subOrderId: string; amountCents: number }[]): string | null {
  const ids = new Set(wanted.map((w) => w.subOrderId));
  if (ids.size !== wanted.length || ids.size !== subOrderIds.length || !subOrderIds.every((id) => ids.has(id))) return "Enter an amount for every seller on this order. Zero is fine.";
  if (wanted.some((w) => !Number.isSafeInteger(w.amountCents) || w.amountCents < 0)) return "Amounts have to be zero or more.";
  return wanted.reduce((n, w) => n + w.amountCents, 0) === amountCents ? null : "The amounts have to add up to the disputed amount.";
}

/** The lost amount as a refund would count it, before tax, so commission comes back by the same rule. */
export function lostAsRefund(part: RefundablePart, lostCents: number): RefundRequest {
  const all = everythingLeft([part]);
  const total = leftWithTax(part);
  if (total === 0 || lostCents <= 0) return { lines: [], shipping: [] };
  if (lostCents >= total) return all;
  const cents = [...all.lines.map((l) => l.cents), ...all.shipping.map((s) => s.cents)];
  const beforeTax = cents.reduce((n, c) => n + c, 0);
  const shares = allocateLargestRemainder(Number((BigInt(lostCents) * BigInt(beforeTax)) / BigInt(total)), cents);
  return { lines: all.lines.map((l, i) => ({ ...l, cents: shares[i] })), shipping: all.shipping.map((s, i) => ({ ...s, cents: shares[all.lines.length + i] })) };
}

// ---- The ledger ----

export function totalsOf(transactions: Pick<BalanceTransactionInfo, "amountCents" | "feeCents">[]): Totals {
  const t = { withdrawnCents: 0, reinstatedCents: 0, feeCents: 0 };
  for (const x of transactions) {
    if (x.amountCents < 0) t.withdrawnCents -= x.amountCents;
    else t.reinstatedCents += x.amountCents;
    t.feeCents += x.feeCents;
  }
  return t;
}

/** chargeback:<id>:txn:<Stripe's id>. What one balance transaction did, whichever way the money went. */
export function transactionEntries(a: { orderId: string; disputeId: string }, t: Pick<BalanceTransactionInfo, "amountCents" | "feeCents" | "netCents">): JournalEntryInput[] {
  const type = t.amountCents > 0 ? ("DISPUTE_REINSTATEMENT" as const) : ("DISPUTE_WITHDRAWAL" as const);
  const shared = { orderId: a.orderId, stripeRef: a.disputeId };
  const entries: JournalEntryInput[] = [
    { ...shared, account: "PLATFORM_CASH", amountCents: t.netCents, type },
    { ...shared, account: "DISPUTE_CLEARING", amountCents: 0 - t.amountCents, type },
    { ...shared, account: "DISPUTE_EXPENSE", amountCents: t.feeCents, type: "DISPUTE_FEE", memo: "Stripe's dispute fee" },
  ];
  return entries.filter((e) => e.amountCents !== 0);
}

interface LossPart extends Share {
  sellerId: string;
}

/** chargeback:<id>:lost. Sales tax isn't here on purpose: Stripe still reports it as owed (S9). */
export function lossEntries(a: { orderId: string; disputeId: string }, parts: LossPart[]): JournalEntryInput[] {
  const shared = { type: "DISPUTE_WITHDRAWAL" as const, orderId: a.orderId, stripeRef: a.disputeId };
  const total = parts.reduce((n, p) => n + p.amountCents, 0);
  const entries: JournalEntryInput[] = [{ ...shared, account: "DISPUTE_CLEARING", amountCents: 0 - total }];
  for (const p of parts) {
    const part = { ...shared, subOrderId: p.subOrderId, sellerId: p.sellerId };
    entries.push({ ...part, account: "SELLER_PAYABLE", amountCents: p.sellerShareCents }, { ...part, account: "DISPUTE_EXPENSE", amountCents: p.amountCents - p.sellerShareCents, memo: "Lost dispute, carried by us" });
  }
  return entries.filter((e) => e.amountCents !== 0);
}

/** Followed by the part's id. A win after the loss puts ":late_win" behind it. */
export const canceledPartJournal = (chargebackId: string): string => "chargeback:" + chargebackId + ":canceled-part:";

export interface CanceledPart {
  subOrderId: string;
  sellerId: string;
  /** The seller paid for the loss, so their earnings are gone already and only our fee is left to give back. */
  sellerPaid: boolean;
  /** Owed to the seller on this part once the loss is booked. */
  owedCents: number;
  /** The lost money as a refund would divide it. */
  sellerCents: number;
  feeCents: number;
  discountCents: number;
  /** Nothing is left of what the buyer paid, so nothing may stay owed. */
  isAll: boolean;
}

/**
 * chargeback:<id>:canceled-part:<part>. A canceled or refunded part is never paid out and can't be refunded after a
 * loss, so its earnings and our fee go back here. What we carry of the loss gets smaller by the same amount.
 */
export function canceledPartEntries(a: { orderId: string; disputeId: string }, p: CanceledPart): JournalEntryInput[] {
  const part = { type: "DISPUTE_WITHDRAWAL" as const, orderId: a.orderId, stripeRef: a.disputeId, subOrderId: p.subOrderId, sellerId: p.sellerId, memo: "Lost dispute on a canceled order" };
  const owed = Math.max(0, p.owedCents);
  const payableCents = p.sellerPaid ? p.discountCents - p.feeCents : p.isAll ? owed : Math.min(owed, p.sellerCents);
  const entries: JournalEntryInput[] = [
    { ...part, account: "SELLER_PAYABLE", amountCents: payableCents },
    { ...part, account: "PLATFORM_REVENUE", amountCents: p.feeCents },
    { ...part, account: "DISCOUNT_EXPENSE", amountCents: 0 - p.discountCents },
    { ...part, account: "DISPUTE_EXPENSE", amountCents: p.discountCents - p.feeCents - payableCents },
  ];
  return entries.filter((e) => e.amountCents !== 0);
}

/** chargeback:<id>:late_win. The loss the other way round. The loss itself stays in the ledger. */
export const lateWinEntries = (a: { orderId: string; disputeId: string }, parts: LossPart[]): JournalEntryInput[] =>
  lossEntries(a, parts).map((e) => ({ ...e, type: "DISPUTE_REINSTATEMENT", amountCents: 0 - e.amountCents, memo: "Dispute won after a loss" }));

// ---- What an admin may still do ----

/** A claim this old has no request still talking to Stripe. */
export const CLAIM_MS = 2 * 60_000;

/** The bank still waits, and Stripe has no more answers from us than it had when the bank started waiting. An answered question that became a dispute can keep its count. */
export const isUnanswered = (d: { status: string; submissionCount: number }, sentBefore: number): boolean => stageOf(d.status) === "respond" && d.submissionCount <= sentBefore;

export type Answer = { ok: true } | { ok: false; code: string; message: string };
const no = (code: string, message: string): Answer => ({ ok: false, code, message });

/** Submit and Accept both answer the bank for good. */
export function checkAnswer(action: "submit" | "accept", c: { stripeStatus: string; evidenceDueAt: Date | null; evidenceSubmittedAt: Date | null; decision: "CHALLENGE" | "ACCEPT" | null }, now: Date): Answer {
  if (c.evidenceSubmittedAt) return no("already_submitted", "Evidence was already sent to the bank. It can only be sent once.");
  if (c.decision && c.decision !== (action === "submit" ? "CHALLENGE" : "ACCEPT")) return no("already_decided", c.decision === "ACCEPT" ? "This dispute was already accepted." : "Evidence is already being sent for this dispute.");
  if (stageOf(c.stripeStatus) !== "respond") return no("wrong_status", "The bank isn't waiting for an answer on this dispute, so that can't be done now.");
  if (c.evidenceDueAt && now >= c.evidenceDueAt) return no("overdue", "The time to answer this dispute is over.");
  if (action === "accept" && isInquiry(c.stripeStatus)) return no("inquiry", "The bank only asked a question, so there's no loss to accept. To give the money back, refund the whole order.");
  return { ok: true };
}
