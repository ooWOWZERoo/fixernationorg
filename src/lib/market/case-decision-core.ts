// What an admin can decide about a buyer case, what it costs and who pays for it. Pure: no database, no Stripe.
import { isFinished, isOverdue, type CaseKind, type CaseOutcome, type CaseStatus } from "./case-core";
import type { RefundRequest } from "./refund-core";

export const OUTCOMES: readonly CaseOutcome[] = ["REFUND_FULL", "REFUND_PARTIAL", "REPLACEMENT", "NO_REFUND"];
export const isRefund = (o: CaseOutcome): boolean => o === "REFUND_FULL" || o === "REFUND_PARTIAL";
/** Both sides read the reason, so it gets more room than an ordinary note. */
export const REASON = { min: 5, max: 2000 } as const;
export const NOTE = { min: 1, max: 4000 } as const;

export type Check = { ok: true } | { ok: false; code: string; message: string };
const no = (code: string, message: string): Check => ({ ok: false, code, message });
const YES: Check = { ok: true };

export interface DecidableCase {
  status: CaseStatus;
  kind: CaseKind;
  sellerDueAt: Date | null;
  sellerRespondedAt: Date | null;
  proposedOutcome: CaseOutcome | null;
  returnReceivedAt: Date | null;
}

/** Whether we can decide this case now, whatever the outcome is. */
export function checkDecidable(c: DecidableCase, now: Date): Check {
  if (isFinished(c.status)) return no("case_closed", "This case is already closed.");
  if (c.status === "OPEN" && !isOverdue(c, now)) return no("too_early", "The seller still has time to answer, so this can't be decided yet.");
  return YES;
}

/** Somebody has to send the item back first: it's a return, or the seller answered by asking for it. */
export const needsReturn = (c: Pick<DecidableCase, "kind" | "sellerRespondedAt" | "proposedOutcome">): boolean => c.kind === "RETURN" || (c.sellerRespondedAt !== null && c.proposedOutcome === null);

/** A refund waits for the item to be back with the seller, unless an admin says why it shouldn't. */
export function checkReturn(c: DecidableCase, outcome: CaseOutcome, overrideReason: string | null): Check {
  if (!isRefund(outcome) || !needsReturn(c) || c.returnReceivedAt !== null || overrideReason !== null) return YES;
  return no("return_not_received", "The seller hasn't said the item is back. Wait for that, or say why the refund shouldn't.");
}

/** A refund on this case that the bank sent back. We charged the seller for it, and the buyer never got it. */
export interface UnpaidRefund {
  outcome: CaseOutcome;
  /** Before tax. */
  cents: number;
}

/** While the buyer is waiting for that money, the only thing left to decide is sending it again. */
export function checkUnpaid(unpaid: UnpaidRefund | null, d: { outcome: CaseOutcome; cents: number }): Check {
  if (!unpaid) return YES;
  if (!isRefund(d.outcome)) return no("buyer_unpaid", "A refund on this case came back, so the buyer still hasn't been paid. Send it again, or have a Super Admin close the case once the buyer has their money.");
  if (d.outcome !== unpaid.outcome || d.cents !== unpaid.cents) return no("send_again_first", "A refund on this case came back. Send that one again, for the same amount, before anything else.");
  return YES;
}

/** What a decision refunds, before tax. `fullCents` is all this case can still get. After a refund came back, it's that same amount again. */
export function decidedCents(outcome: CaseOutcome, partialCents: number | null, fullCents: number, unpaid: UnpaidRefund | null = null): { ok: true; cents: number } | Extract<Check, { ok: false }> {
  const bad = (code: string, message: string) => ({ ok: false as const, code, message });
  if (unpaid) {
    const cents = partialCents ?? unpaid.cents;
    const check = checkUnpaid(unpaid, { outcome, cents });
    return check.ok ? { ok: true, cents } : check;
  }
  if (!isRefund(outcome)) return partialCents === null ? { ok: true, cents: 0 } : bad("bad_amount", "Only a partial refund takes an amount.");
  if (fullCents <= 0) return bad("nothing_to_refund", "There's nothing left to refund on this item.");
  if (outcome === "REFUND_FULL") return partialCents === null ? { ok: true, cents: fullCents } : bad("bad_amount", "Only a partial refund takes an amount.");
  if (partialCents === null || !Number.isSafeInteger(partialCents) || partialCents <= 0 || partialCents >= fullCents) return bad("bad_amount", "A partial refund is more than zero and less than the full amount.");
  return { ok: true, cents: partialCents };
}

/** The item first, then the shipping, then this seller's other items. Null when it doesn't fit. */
export function spreadRefund(cents: number, a: { lineId: string; subOrderId: string; shippingLeftCents: number; lines: { id: string; leftCents: number }[] }): RefundRequest | null {
  let left = cents;
  const take = (most: number) => {
    const n = Math.min(left, Math.max(0, most));
    left -= n;
    return n;
  };
  const line = a.lines.find((l) => l.id === a.lineId);
  if (!line || !Number.isSafeInteger(cents) || cents <= 0) return null;
  const lines = [{ lineId: line.id, cents: take(line.leftCents) }];
  const shipping = take(a.shippingLeftCents);
  for (const l of a.lines) if (l.id !== line.id) lines.push({ lineId: l.id, cents: take(l.leftCents) });
  if (left > 0) return null;
  return { lines: lines.filter((l) => l.cents > 0), shipping: shipping > 0 ? [{ subOrderId: a.subOrderId, cents: shipping }] : [] };
}

/** What the form starts with. An admin can change all of it, and nothing happens until they save. */
export function suggestDecision(c: Pick<DecidableCase, "kind" | "proposedOutcome">, a: { proposedCents: number | null; fullCents: number; restockingFeeBps: number }): { outcome: CaseOutcome; cents: number | null } | null {
  if (a.fullCents <= 0) return null;
  if (c.kind === "RETURN" && c.proposedOutcome === null && a.restockingFeeBps > 0) {
    const fee = Math.floor((a.fullCents * a.restockingFeeBps) / 10_000);
    return fee > 0 && fee < a.fullCents ? { outcome: "REFUND_PARTIAL", cents: a.fullCents - fee } : { outcome: "REFUND_FULL", cents: null };
  }
  if (c.proposedOutcome === "REFUND_PARTIAL" && a.proposedCents !== null && a.proposedCents > 0 && a.proposedCents < a.fullCents) return { outcome: "REFUND_PARTIAL", cents: a.proposedCents };
  if (c.proposedOutcome === "REPLACEMENT") return { outcome: "REPLACEMENT", cents: null };
  return c.proposedOutcome === "REFUND_FULL" ? { outcome: "REFUND_FULL", cents: null } : null;
}

// ---- Who pays ----

export const SHORTFALL_PAYERS = ["seller_then_platform", "seller_only", "platform"] as const;
export type ShortfallPayer = (typeof SHORTFALL_PAYERS)[number];

/**
 * What the seller can't cover on this order (OD7): first their money on other orders that
 * hasn't gone out yet, then us. The part the seller keeps stays owed in the ledger, and
 * comes out of their next payout.
 */
export function splitShortfall(uncoveredCents: number, nextPayoutCents: number, payer: ShortfallPayer): { nextPayoutCents: number; owedCents: number; platformCents: number } {
  const uncovered = Math.max(0, uncoveredCents);
  if (payer === "platform") return { nextPayoutCents: 0, owedCents: 0, platformCents: uncovered };
  const next = Math.min(uncovered, Math.max(0, nextPayoutCents));
  return payer === "seller_only" ? { nextPayoutCents: next, owedCents: uncovered - next, platformCents: 0 } : { nextPayoutCents: next, owedCents: 0, platformCents: uncovered - next };
}

/** What a refund costs the seller, split by where each cent comes from. The parts always add up to costCents. */
export interface WhoPays {
  costCents: number;
  reserveCents: number;
  /** Money for this order that hasn't been sent. */
  unsentCents: number;
  /** Taken back from what was already sent. */
  takeBackCents: number;
  nextPayoutCents: number;
  /** The seller owes it, with nothing in sight to take it from. */
  owedCents: number;
  platformCents: number;
}

export interface RefundCosts {
  costCents: number;
  reserveCents: number;
  takeBackCents: number;
  /** Everything the seller owes on this part once the refund is done, older debts included. */
  debtCents: number;
}

/** The part of the debt that this refund caused. The rest was there before. */
export const uncoveredOf = (a: RefundCosts): number => Math.max(0, Math.min(Math.max(0, a.costCents) - a.reserveCents - a.takeBackCents, a.debtCents));

export function whoPays(a: RefundCosts & { nextPayoutCents: number; payer: ShortfallPayer }): WhoPays {
  const costCents = Math.max(0, a.costCents);
  const uncovered = uncoveredOf(a);
  return { costCents, reserveCents: a.reserveCents, takeBackCents: a.takeBackCents, unsentCents: costCents - a.reserveCents - a.takeBackCents - uncovered, ...splitShortfall(uncovered, a.nextPayoutCents, a.payer) };
}

/** Buyer protection is what we cover (OD6, OD7). A change of mind isn't, so a return leaves the debt with the seller (R9). */
export const isProtected = (kind: CaseKind): boolean => kind !== "RETURN";

// ---- Where a decision stands ----

export interface DecisionRow {
  seq: number;
  approvedAt: Date | null;
  executedAt: Date | null;
  failure: string | null;
}
export type DecisionState = "waiting" | "replaced" | "running" | "failed" | "done";

/** `latestSeq` is the newest one on the case. An older one that wasn't approved can't be any more. */
export function decisionState(d: DecisionRow, latestSeq: number): DecisionState {
  if (d.executedAt) return "done";
  if (d.approvedAt) return d.failure === null ? "running" : "failed";
  return d.seq === latestSeq ? "waiting" : "replaced";
}
