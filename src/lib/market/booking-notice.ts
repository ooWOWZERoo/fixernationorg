// What we tell the buyer and the seller each time a booking moves on. Pure. The page notice and the email say the same thing.
// The address of the visit isn't one of the facts, so it can't end up in either.
import { formatCents } from "./terms-form";

export const BOOKING_EVENTS = ["BALANCE_DUE", "DONE", "BALANCE_PAID", "BALANCE_UNPAID", "CANCELED_IN_TIME", "CANCELED_LATE", "CANCELED_BY_SELLER", "NO_SHOW", "BUYER_CONFIRMED", "UPCOMING", "OUTCOME_NEEDED"] as const;
export type BookingEvent = (typeof BOOKING_EVENTS)[number];
export type BookingSide = "BUYER" | "SELLER";

export interface NoticeFacts {
  title: string;
  shop: string;
  /** Day, time and zone, as text. */
  when: string;
  /** When the balance is due, as text. */
  due: string | null;
  depositCents: number;
  balanceCents: number;
  /** What the buyer's card was charged for the balance, tax included. */
  balancePaidCents: number;
  /** What a cancellation gave back, tax included. */
  refundCents: number;
  sellerPaysCardFee: boolean;
}

export interface Notice {
  title: string;
  lines: string[];
}

const KEEPS = "You keep the deposit, less our share of the fee. Your payout wait has started.";

/** Null when there's nothing to tell that side. */
export function bookingNotice(event: BookingEvent, side: BookingSide, f: NoticeFacts): Notice | null {
  const what = f.title + ", " + f.when + ".";
  const cardFee = f.sellerPaysCardFee ? [" Stripe keeps its card fee on a refund, so that comes out of your next payout."] : [];
  const texts: Record<BookingEvent, Record<BookingSide, Notice | null>> = {
    BALANCE_DUE: {
      BUYER: { title: "Your balance is due", lines: [f.shop + " says the work is done.", what, "The other " + formatCents(f.balanceCents) + " is due by " + f.due + ". You can pay it from your booking page.", "If the work isn't finished, message the seller from that page before you pay."] },
      SELLER: { title: "We asked the buyer for the balance", lines: ["You marked this booking as done.", what, "The buyer has until " + f.due + " to pay the other " + formatCents(f.balanceCents) + ". If they don't, you keep the deposit, less our share of the fee."] },
    },
    DONE: {
      BUYER: { title: "Your booking is marked as done", lines: [f.shop + " says the work is done.", what, "You paid in full when you booked, so there's nothing left to pay."] },
      SELLER: { title: "Your payout wait has started", lines: ["You marked this booking as done, and the buyer has paid in full.", what] },
    },
    BALANCE_PAID: {
      BUYER: { title: "Your balance is paid", lines: ["Your payment of " + formatCents(f.balancePaidCents) + " to " + f.shop + " went through. That's everything for this booking.", what] },
      SELLER: { title: "The buyer paid the balance", lines: ["This booking is paid in full, and your payout wait has started.", what] },
    },
    BALANCE_UNPAID: {
      BUYER: { title: "The time to pay your balance is over", lines: ["The other " + formatCents(f.balanceCents) + " wasn't paid by " + f.due + ", so this booking is closed. " + f.shop + " keeps your deposit.", what] },
      SELLER: { title: "The buyer didn't pay the balance", lines: ["The time to pay it is over. " + KEEPS, what] },
    },
    CANCELED_IN_TIME: {
      BUYER: { title: "Your booking is canceled", lines: ["You canceled in time, so we're refunding " + formatCents(f.refundCents) + " to the card you paid with. Your bank may take a few days to show it.", what] },
      SELLER: { title: "A buyer canceled their booking", lines: ["They canceled in time, so they get their deposit back and the time is open again." + cardFee.join(""), what] },
    },
    CANCELED_LATE: {
      BUYER: { title: "Your booking is canceled", lines: ["The free cancellation time had passed, so " + f.shop + " keeps your deposit of " + formatCents(f.depositCents) + ".", what] },
      SELLER: { title: "A buyer canceled their booking", lines: ["They canceled after the free cancellation time, and the time is open again. " + KEEPS, what] },
    },
    CANCELED_BY_SELLER: {
      BUYER: { title: "The seller canceled your booking", lines: [f.shop + " can't make it, so we're refunding " + formatCents(f.refundCents) + " to the card you paid with. Your bank may take a few days to show it.", what] },
      SELLER: { title: "You canceled a booking", lines: ["The buyer gets back everything they paid, and the time is open again." + cardFee.join(""), what] },
    },
    NO_SHOW: {
      BUYER: { title: "Your booking was marked as missed", lines: [f.shop + " says you weren't there, so they keep your deposit of " + formatCents(f.depositCents) + ".", what, "If that's wrong, message them from your booking page."] },
      SELLER: { title: "You marked a booking as missed", lines: [KEEPS, what] },
    },
    BUYER_CONFIRMED: {
      BUYER: null,
      SELLER: { title: "The buyer confirmed the work is done", lines: ["It doesn't change your payout date.", what] },
    },
    UPCOMING: {
      BUYER: { title: "Your booking is coming up", lines: ["This is a reminder of your booking with " + f.shop + ".", what, "If something has changed, message the seller from your booking page."] },
      SELLER: { title: "You have a booking coming up", lines: ["This is a reminder of a booking for " + f.shop + ".", what, "You'll find the address on your bookings page."] },
    },
    OUTCOME_NEEDED: {
      BUYER: null,
      SELLER: { title: "Did this happen? Mark it done or missed", lines: [what, "Open the booking and say how it went. Until you do, we can't " + (f.balanceCents > 0 ? "ask the buyer for the balance or pay you." : "pay you.")] },
    },
  };
  return texts[event][side];
}

const EVENT_TEXT: Record<BookingEvent, string> = {
  BALANCE_DUE: "Balance due", DONE: "Booking done", BALANCE_PAID: "Balance paid", BALANCE_UNPAID: "Balance not paid", CANCELED_IN_TIME: "Booking canceled in time",
  CANCELED_LATE: "Booking canceled late", CANCELED_BY_SELLER: "Booking canceled by the seller", NO_SHOW: "Booking missed", BUYER_CONFIRMED: "Buyer confirmed the work", UPCOMING: "Booking reminder", OUTCOME_NEEDED: "How did it go",
};

/** The saved name of an email, such as BOOKING_BUYER_BALANCE_DUE. */
export const noticeKind = (event: BookingEvent, side: BookingSide): string => "BOOKING_" + side + "_" + event;
export function readNoticeKind(kind: string): { event: BookingEvent; side: BookingSide } | null {
  const [, side, name] = /^BOOKING_(BUYER|SELLER)_(.+)$/.exec(kind) ?? [];
  const event = BOOKING_EVENTS.find((e) => e === name);
  return event ? { event, side: side as BookingSide } : null;
}
/** For an admin looking at emails that haven't gone out. */
export function noticeKindText(kind: string): string | null {
  const read = readNoticeKind(kind);
  return read && EVENT_TEXT[read.event] + " email to the " + (read.side === "BUYER" ? "buyer" : "seller");
}
