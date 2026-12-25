// Booking rules and money: who can book what, what the deposit is, and how our fee is earned as the
// buyer pays. No database, so it can be unit tested. booking-checkout.ts and finalize.ts use it.
import { isOwnListing, STRIPE_MIN_CHARGE_CENTS, type CheckoutSeller, type CheckoutViewer } from "./checkout-core";
import { effectiveRequirement, hasValidCredential, readState, type CredentialLike } from "./credential-rules";
import { MarketError } from "./errors";
import type { PaidLine, PaidSubOrder } from "./finalize-core";
import { proportionKept } from "./money";
import { connectView } from "./onboarding";

// ---- money -----------------------------------------------------------------

/** The deposit is this share of the price, rounded half up. The balance is always the rest, so the two add up to the price. */
export function depositCentsFor(priceCents: number, depositBps: number): number {
  if (!Number.isSafeInteger(priceCents) || priceCents < 0) throw new RangeError("price must be a whole number, zero or more");
  if (!Number.isInteger(depositBps) || depositBps < 0 || depositBps > 10_000) throw new RangeError("deposit must be between 0 and 10000 basis points");
  return Math.floor((priceCents * depositBps + 5_000) / 10_000);
}

/** What's left after the deposit, when it's more than nothing but less than a card can be charged. It could never be paid. Null when it's fine. */
export function unpayableBalanceCents(priceCents: number, depositBps: number): number | null {
  const balanceCents = priceCents - depositCentsFor(priceCents, depositBps);
  return balanceCents > 0 && balanceCents < STRIPE_MIN_CHARGE_CENTS ? balanceCents : null;
}

export type DepositProblem = "no_deposit" | "deposit_too_small" | "balance_too_small";

/** Why this deposit can't be charged, or null when it can. Going live and booking both ask this, so a live service can always be booked. */
export function depositProblem(priceCents: number, depositBps: number | null): DepositProblem | null {
  // Approved rules, Q2.
  if (!depositBps) return "no_deposit";
  if (depositCentsFor(priceCents, depositBps) < STRIPE_MIN_CHARGE_CENTS) return "deposit_too_small";
  return unpayableBalanceCents(priceCents, depositBps) === null ? null : "balance_too_small";
}

/**
 * How much of a fee or commission on the full price is earned once `collectedCents` of that price has been paid.
 * With the whole price paid it's the whole amount, so what the balance adds is this again minus what the deposit earned.
 */
export const earnedCents = (amountCents: number, collectedCents: number, priceCents: number): number =>
  amountCents - proportionKept(amountCents, priceCents - collectedCents, priceCents);

type CollectedLine = Pick<PaidLine, "grossCents" | "platformFeeCents" | "fixedFeeShareCents">;
type CollectedPart = Pick<PaidSubOrder, "itemsCents" | "platformFeeCents" | "fixedFeeCents"> & { lines: CollectedLine[] };

/**
 * The part of a booking that one payment covers: `addCents` of the price, on top of the `beforeCents` paid earlier.
 * What the deposit and the balance earn this way adds up to the fee on the full price, to the cent.
 */
export function paidPart<P extends CollectedPart>(part: P, beforeCents: number, addCents: number): P {
  const [line] = part.lines;
  const priceCents = line?.grossCents ?? 0;
  if (part.lines.length !== 1 || beforeCents < 0 || addCents < 1 || beforeCents + addCents > priceCents) throw new MarketError("payment_mismatch", "This payment doesn't fit the booking's price.");
  const earned = (cents: number) => earnedCents(cents, beforeCents + addCents, priceCents) - earnedCents(cents, beforeCents, priceCents);
  return {
    ...part,
    itemsCents: addCents,
    platformFeeCents: earned(part.platformFeeCents),
    fixedFeeCents: earned(part.fixedFeeCents),
    lines: [{ ...line, grossCents: addCents, platformFeeCents: earned(line.platformFeeCents), fixedFeeShareCents: earned(line.fixedFeeShareCents) }],
  };
}

/**
 * A booking's part of an order, with only what was paid so far in place of the full price. The saved line keeps
 * the full price and fee. The ledger, refunds and the seller's earnings count what was collected.
 */
export const collectedPart = <P extends CollectedPart>(part: P, collectedCents: number): P => paidPart(part, 0, collectedCents);

/** What the buyer has paid of the price so far, before tax. */
export const collectedCents = (payments: { status: string; amountCents: number }[]): number => payments.reduce((n, p) => (p.status === "PAID" ? n + p.amountCents : n), 0);

/**
 * How much of a payment's price was refunded, leaving out the tax that went back with it. Tax always follows the running
 * total (refund-core.ts), so what was refunded in all belongs to exactly one amount.
 */
export function refundedBeforeTax(p: { amountCents: number; taxCents: number; refundedCents: number }): number {
  let [low, high] = [0, p.amountCents];
  while (low < high) {
    const cents = Math.floor((low + high) / 2);
    if (cents + earnedCents(p.taxCents, cents, p.amountCents) < p.refundedCents) low = cents + 1;
    else high = cents;
  }
  return low;
}

interface PaidPayment {
  kind: string;
  amountCents: number;
  taxCents: number;
  refundedCents: number;
  processingFeeCents: number | null;
}
type SplittablePart = CollectedPart & { taxCents: number; lines: (CollectedLine & { taxCents: number; refundedCents: number; commissionCents: number; processingFeeCents: number | null })[] };

/**
 * A booking's part of an order as if one of its two payments were all there is. Each Stripe refund comes off one charge,
 * so each is worked out on that charge's own price, tax, fees and commission. `depositCommissionCents` is what the
 * deposit earned the affiliate. The rest of the line's commission came with the balance.
 */
export function partOfPayment<P extends SplittablePart>(part: P, payments: PaidPayment[], payment: PaidPayment, depositCommissionCents: number): P {
  const isBalance = payment.kind === "BALANCE";
  const beforeCents = isBalance ? payments.reduce((n, p) => (p.kind === "DEPOSIT" ? n + p.amountCents : n), 0) : 0;
  const own = paidPart(part, beforeCents, payment.amountCents);
  const total = part.lines[0].commissionCents;
  const first = payments.length > 1 ? Math.min(total, depositCommissionCents) : total;
  return {
    ...own, taxCents: payment.taxCents,
    lines: [{ ...own.lines[0], taxCents: payment.taxCents, processingFeeCents: payment.processingFeeCents, refundedCents: refundedBeforeTax(payment), commissionCents: isBalance ? total - first : first }],
  };
}

// ---- can this be booked ------------------------------------------------------

export interface BookingCandidate {
  listing: { status: string; type: string; currency: string; priceCents: number };
  /** The state of each place the service is offered in. Null when a territory doesn't say. */
  states: readonly (string | null)[];
  /** Null when the seller never filled in the service details. */
  depositBps: number | null;
  category: { active: boolean; requiresCredential: unknown; parent: { active: boolean; requiresCredential: unknown } | null };
  seller: CheckoutSeller & { timezone: string; credentials: CredentialLike[] };
}

export interface BookingProblem {
  code: "not_bookable" | "seller_not_ready" | "own_listing" | DepositProblem | "credential_missing";
  message: string;
}

const NOT_NOW = "This service can't be booked right now.";
const DEPOSIT_TEXT: Record<DepositProblem, string> = {
  no_deposit: NOT_NOW,
  deposit_too_small: "Card payments start at $0.50, and this deposit is less than that, so it can't be booked online.",
  balance_too_small: "Card payments start at $0.50, and less than that would be left to pay after the deposit, so it can't be booked online.",
};

/**
 * Null when it can be booked. The first problem found is the one shown. Before there's an address, a license has to cover
 * at least one state the service is offered in. Checkout asks again with the state of the address.
 */
export function bookingProblem(c: BookingCandidate, v: CheckoutViewer, now: Date, opts: { state?: string | null } = {}): BookingProblem | null {
  const { listing, seller, category } = c;
  const no = (code: BookingProblem["code"], message: string): BookingProblem => ({ code, message });
  const open = listing.type === "SERVICE" && listing.status === "APPROVED" && seller.status === "ACTIVE" && category.active && (category.parent === null || category.parent.active);
  if (!open || (seller.isTest && v.production) || listing.currency.toLowerCase() !== "usd") return no("not_bookable", NOT_NOW);
  if (connectView(seller).state !== "ready" || seller.agreementAcceptedVersion === null || seller.stripeSimulated !== v.simulated) {
    return no("seller_not_ready", "This seller can't take bookings right now.");
  }
  if (v.buyerId !== null && isOwnListing(v.buyerId, v.buyerPayoutAccounts, seller)) return no("own_listing", "This is your own shop's service, so you can't book it.");
  const deposit = depositProblem(listing.priceCents, c.depositBps);
  if (deposit) return no(deposit, DEPOSIT_TEXT[deposit]);
  // A listing whose places are all gone has no state for a license to match. Insurance has no state rule, and a category
  // that asks for nothing doesn't care, so only a category that needs a license turns the booking away.
  const states = opts.state ? [opts.state] : c.states.length > 0 ? c.states : [null];
  if (!states.some((state) => hasValidCredential(seller, category, now, { state }))) {
    const nowhere = !opts.state && !states.some((s) => readState(s) !== null) && effectiveRequirement(category).includes("LICENSE");
    return no("credential_missing", nowhere ? "This service needs a state license, and the seller hasn't listed a state they work in. It can't be booked until they do." : "This seller can't take bookings right now. We're waiting for a current license or insurance.");
  }
  return null;
}
