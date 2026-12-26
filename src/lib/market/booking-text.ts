// Words for bookings. Pure, so pages, emails and tests can all use it. Times are always shown on the seller's clock.
import { cancelFreeUntil, cancelTerms } from "./booking-lifecycle-core";
import type { StatusText } from "./order-text";
import { zoneLabel } from "./slots-core";

export const bookingPath = (bookingId: string) => "/account/bookings/" + encodeURIComponent(bookingId);
export const SELLER_BOOKINGS_PATH = "/account/seller/bookings";

/** One booking in the seller's list. */
export const sellerBookingPath = (sellerId: string, bookingId: string) => SELLER_BOOKINGS_PATH + "?sellerId=" + encodeURIComponent(sellerId) + "&booking=" + encodeURIComponent(bookingId);

const format = (tz: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...options });
export const bookingDay = (at: string | Date, tz: string): string => format(tz, { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(at));
// Some browsers put a narrow space before AM and the server doesn't, which React would complain about.
export const bookingTime = (at: string | Date, tz: string): string => format(tz, { hour: "numeric", minute: "2-digit" }).format(new Date(at)).replace(/\s/g, " ");
/** "Monday, January 4, 2027, 10:00 AM to 11:00 AM, Eastern Time" */
export const bookingWhen = (b: { startAt: string | Date; endAt: string | Date; timezone: string }): string =>
  bookingDay(b.startAt, b.timezone) + ", " + bookingTime(b.startAt, b.timezone) + " to " + bookingTime(b.endAt, b.timezone) + ", " + zoneLabel(b.timezone);

/** "Monday, January 11, 2027 at 3:00 PM, Eastern Time" */
export const dueText = (at: string | Date, tz: string): string => bookingDay(at, tz) + " at " + bookingTime(at, tz) + ", " + zoneLabel(tz);

const hoursText = (hours: number): string => hours + (hours === 1 ? " hour" : " hours");

/**
 * When free cancellation ends for one start time, and what happens after. It asks the same two functions the cancel
 * button does, so the time shown is the time enforced. Hours are real hours: across a clock change the time of day moves.
 */
export function cancelText(b: { startAt: string | Date; timezone: string; cancelFreeHours: number }, now: Date): string {
  const at = { startAt: new Date(b.startAt), cancelFreeHours: b.cancelFreeHours };
  const terms = cancelTerms(at, now);
  if (terms === "started") return "The start time has passed, so this can't be canceled.";
  if (terms === "late") {
    return "The free cancellation time has passed. It ends " + hoursText(b.cancelFreeHours) + " before the start, so if you cancel, the seller keeps your deposit.";
  }
  const until = "You can cancel for free until " + dueText(cancelFreeUntil(at), b.timezone);
  return b.cancelFreeHours === 0 ? until + ", when it starts." : until + ". That's " + hoursText(b.cancelFreeHours) + " before the start. After that, the seller keeps your deposit.";
}

export type BookingState = "PENDING_PAYMENT" | "CONFIRMED" | "COMPLETED" | "AWAITING_BALANCE" | "UNPAID_BALANCE" | "CANCELED_BY_BUYER" | "CANCELED_BY_SELLER" | "NO_SHOW" | "EXPIRED" | "REFUNDED";

const STATUS: Record<BookingState | "LATE" | "CHECKING", StatusText> = {
  PENDING_PAYMENT: { tone: "watch", text: "Waiting for the deposit" },
  CONFIRMED: { tone: "ok", text: "Booked" },
  COMPLETED: { tone: "ok", text: "Done" },
  AWAITING_BALANCE: { tone: "watch", text: "Balance due" },
  UNPAID_BALANCE: { tone: "action", text: "Balance not paid" },
  CANCELED_BY_BUYER: { tone: "neutral", text: "Canceled" },
  CANCELED_BY_SELLER: { tone: "neutral", text: "Canceled by the seller" },
  NO_SHOW: { tone: "neutral", text: "Missed" },
  EXPIRED: { tone: "neutral", text: "Ended without payment" },
  REFUNDED: { tone: "neutral", text: "Refunded" },
  LATE: { tone: "action", text: "Paid too late" },
  CHECKING: { tone: "watch", text: "Checking your payment" },
};
export const bookingStatusText = (b: { status: BookingState; late?: boolean; checking?: boolean }): StatusText => STATUS[b.late ? "LATE" : b.checking ? "CHECKING" : b.status];
