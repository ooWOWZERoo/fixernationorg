// Emails after the deposit on a marketplace booking is paid. Same look as the order emails.
// Never add the address of the visit here: email isn't a private place for it.
import { formatCents } from "../market/terms-form";
import { build } from "./market-seller-invite";

interface BookingFacts {
  orderId: string;
  simulated: boolean;
  shopName: string;
  title: string;
  /** Day, time and time zone, as text. */
  when: string;
  depositCents: number;
  balanceCents: number;
  url: string;
}

const subjectFor = (simulated: boolean, text: string) => (simulated ? "[Simulated] " : "") + text;

export function buildBookingPaidEmail(o: BookingFacts & { totalCents: number; /** When free cancellation ends. */ canceling: string }) {
  return build({
    subject: subjectFor(o.simulated, "Your Fixer Market booking is confirmed"),
    heading: "You're booked",
    greeting: "Hi there,",
    paragraphs: [
      `Your payment of ${formatCents(o.totalCents)} went through, and ${o.shopName} has your booking.`,
      o.title,
      o.when,
      o.balanceCents > 0 ? `That was the deposit. The other ${formatCents(o.balanceCents)} is due after the work is done.` : "You've paid in full, so there's nothing left to pay.",
      o.canceling,
      "Your order number is " + o.orderId + ".",
    ],
    button: "See your booking",
    url: o.url,
    footer: "You're getting this because you booked a service on Fixer Market.",
  });
}

export function buildNewBookingEmail(o: BookingFacts) {
  return build({
    subject: subjectFor(o.simulated, "You have a new booking on Fixer Market"),
    heading: "Someone booked you",
    greeting: "Hi there,",
    paragraphs: [
      `There's a new booking for ${o.shopName}:`,
      o.title,
      o.when,
      o.balanceCents > 0 ? `The buyer paid a deposit of ${formatCents(o.depositCents)}. The other ${formatCents(o.balanceCents)} is due after the work is done.` : `The buyer paid the full ${formatCents(o.depositCents)}.`,
      "Order number: " + o.orderId,
      "The address is on your bookings page. We keep it out of email to protect the buyer's privacy.",
    ],
    button: "See your bookings",
    url: o.url,
    footer: "You're getting this because you own this shop on Fixer Market.",
  });
}

/** Everything that happens after the deposit. The words come from booking-notice.ts. */
export function buildBookingNoticeEmail(o: { simulated: boolean; orderId: string; title: string; lines: string[]; buyer: boolean; manager?: boolean; url: string }) {
  return build({
    subject: subjectFor(o.simulated, o.title),
    heading: o.title,
    greeting: "Hi there,",
    paragraphs: [...o.lines, "Order number: " + o.orderId],
    button: o.buyer ? "See your booking" : "See your bookings",
    url: o.url,
    footer: o.buyer ? "You're getting this because you booked a service on Fixer Market." : "You're getting this because you " + (o.manager ? "manage" : "own") + " this shop on Fixer Market.",
  });
}
