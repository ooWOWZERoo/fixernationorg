// Payout arithmetic and the weekly schedule. Pure: no database, no Stripe.
import type { JournalEntryInput } from "./ledger-core";
import type { RuleValue, Weekday } from "./rules-core";

/**
 * What a seller is owed, from the ledger: money owed is a negative SELLER_PAYABLE,
 * so this flips the sign. Below zero means the seller owes us.
 */
export function owedCents(entries: { account: string; amountCents: number }[]): number {
  return 0 - entries.reduce((sum, e) => sum + (e.account === "SELLER_PAYABLE" ? e.amountCents : 0), 0);
}

/**
 * Who can still be paid for finished orders. A shop that closed in good standing gets its last payouts; one that was
 * suspended, or suspended and then closed, doesn't. Reinstating clears `suspendedAt`, closing doesn't.
 */
export const sellerCanBePaid = (s: { status: string; suspendedAt: Date | null }): boolean => s.status === "ACTIVE" || (s.status === "CLOSED" && s.suspendedAt === null);

/** What can be sent now. `inFlightCents` is saved but not confirmed by Stripe. `heldBackCents` is what this payout puts in the seller's reserve. */
export function payableNow(a: { owedCents: number; inFlightCents: number; heldBackCents: number }): number {
  if (a.inFlightCents < 0 || a.heldBackCents < 0) throw new RangeError("in-flight and held-back amounts can't be negative");
  return Math.max(0, a.owedCents - a.inFlightCents - a.heldBackCents);
}

export interface Debt {
  subOrderId: string;
  orderId: string;
  cents: number;
}

/** Pays off what the seller owes first (R9), oldest debt first. Whatever is left can be sent. */
export function netDebts(payableCents: number, debts: Debt[]): { offsets: Debt[]; leftCents: number } {
  let leftCents = payableCents;
  const offsets: Debt[] = [];
  for (const d of debts) {
    const cents = Math.min(leftCents, d.cents);
    if (cents <= 0) continue;
    offsets.push({ ...d, cents });
    leftCents -= cents;
  }
  return { offsets, leftCents };
}

/** offset:<id>. Moves what we owe on one order to what the seller owes on another. Cash stays where it is. */
export function offsetEntries(a: { sellerId: string; from: { orderId: string; subOrderId: string }; to: Debt }): JournalEntryInput[] {
  const shared = { account: "SELLER_PAYABLE" as const, type: "ADJUSTMENT" as const, sellerId: a.sellerId };
  return [
    { ...shared, orderId: a.from.orderId, subOrderId: a.from.subOrderId, amountCents: a.to.cents, memo: "Used to pay what the seller owes on another order" },
    { ...shared, orderId: a.to.orderId, subOrderId: a.to.subOrderId, amountCents: -a.to.cents, memo: "Paid from the seller's earnings on another order" },
  ];
}

export interface ChargeRoom {
  paymentId: string;
  /** What Stripe still lets us send from this charge. */
  leftCents: number;
}

export interface TransferPiece {
  paymentId: string;
  cents: number;
  usesSourceCharge: boolean;
}

/**
 * Stripe won't let the transfers from one charge add up to more than the charge.
 * So send what fits from it, and the rest from our own balance as another transfer.
 */
export function splitTransfer(cents: number, charges: ChargeRoom[]): TransferPiece[] {
  if (charges.length === 0) throw new RangeError("a transfer needs a payment");
  const pieces: TransferPiece[] = [];
  let left = cents;
  for (const c of charges) {
    const part = Math.min(left, Math.max(0, c.leftCents));
    if (part <= 0) continue;
    pieces.push({ paymentId: c.paymentId, cents: part, usesSourceCharge: true });
    left -= part;
  }
  if (left > 0) pieces.push({ paymentId: charges[charges.length - 1].paymentId, cents: left, usesSourceCharge: false });
  return pieces;
}

const DAY_MS = 86_400_000;
/** As Date.getUTCDay() numbers them. */
const DAY_NUMBER: Record<Weekday, number> = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };

/** The start (midnight UTC) of the latest payout day, today included. */
export function latestPayoutDay(now: Date, cadence: RuleValue<"payoutCadence">): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today - ((now.getUTCDay() - DAY_NUMBER[cadence.day] + 7) % 7) * DAY_MS);
}

export const nextPayoutDay = (now: Date, cadence: RuleValue<"payoutCadence">): Date => new Date(latestPayoutDay(now, cadence).getTime() + 7 * DAY_MS);

/** True until a sweep has run on or after the latest payout day, so a missed one is caught up the next day. */
export const payoutsDue = (now: Date, lastSweepAt: Date | null, cadence: RuleValue<"payoutCadence">): boolean =>
  lastSweepAt === null || lastSweepAt < latestPayoutDay(now, cadence);
