// What can happen to a booking after its deposit is paid, and when. Pure: no database, no Stripe.
import { MAX_SESSION_SECONDS, MIN_SESSION_SECONDS } from "./gateway/checkout";

const HOUR = 3_600_000;

/** The free cancellation hours the buyer agreed to, from the terms saved with the order. The booking has the same number. */
export function agreedCancelHours(termsSnapshot: unknown, saved: number): number {
  const hours = (termsSnapshot as { booking?: { cancelFreeHours?: unknown } } | null)?.booking?.cancelFreeHours;
  return typeof hours === "number" && Number.isInteger(hours) && hours >= 0 ? hours : saved;
}

export type CancelTerms =
  /** The buyer gets the deposit back. */
  | "free"
  /** The seller keeps the deposit. */
  | "late"
  /** Too late to call off: the seller says how it went. */
  | "started";

/** R15, measured to the start. Exactly the agreed number of hours before it is still free. */
export function cancelTerms(b: { startAt: Date; cancelFreeHours: number }, now: Date): CancelTerms {
  const left = b.startAt.getTime() - now.getTime();
  return left <= 0 ? "started" : left >= b.cancelFreeHours * HOUR ? "free" : "late";
}

export const cancelFreeUntil = (b: { startAt: Date; cancelFreeHours: number }): Date => new Date(b.startAt.getTime() - b.cancelFreeHours * HOUR);

/** Done and missed can only be said once the booking has begun. */
export const hasStarted = (startAt: Date, now: Date): boolean => now.getTime() > startAt.getTime();

/**
 * When a balance payment page should end, in Unix seconds: within a day, and never after the balance is due. Null when
 * there's too little time left for Stripe to open one. A minute is kept clear of both of Stripe's limits.
 */
export function balancePageEnds(now: Date, balanceDueAt: Date): number | null {
  const start = Math.floor(now.getTime() / 1000);
  const end = Math.min(start + MAX_SESSION_SECONDS - 60, Math.floor(balanceDueAt.getTime() / 1000));
  return end - start >= MIN_SESSION_SECONDS + 60 ? end : null;
}

export interface BookingFacts {
  status: string;
  startAt: Date;
  cancelFreeHours: number;
  balanceDueAt: Date | null;
  confirmedByBuyerAt: Date | null;
  /** Stripe took a payment we couldn't match, or a refund isn't finished. An admin or the daily run has to go first. */
  blocked: boolean;
}

/** The buttons a buyer gets. The server checks each again. */
export function buyerActions(b: BookingFacts, now: Date): { cancel: "free" | "late" | null; pay: boolean; confirm: boolean } {
  const terms = cancelTerms(b, now);
  return {
    cancel: b.status === "CONFIRMED" && !b.blocked && terms !== "started" ? terms : null,
    pay: b.status === "AWAITING_BALANCE" && !b.blocked && b.balanceDueAt !== null && balancePageEnds(now, b.balanceDueAt) !== null,
    confirm: b.status === "COMPLETED" && b.confirmedByBuyerAt === null,
  };
}

/** The buttons a seller's team gets, before roles. */
export function sellerActions(b: BookingFacts, now: Date): { complete: boolean; noShow: boolean; cancel: boolean } {
  const open = b.status === "CONFIRMED" && !b.blocked;
  const started = hasStarted(b.startAt, now);
  return { complete: open && started, noShow: open && started, cancel: open };
}
