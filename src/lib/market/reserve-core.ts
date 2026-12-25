// Reserve arithmetic. Pure: no database, no Stripe. Whole cents, always rounded down, so
// rounding never keeps more of a seller's money than the rate says.
import { lineNetCents, lineTerms, type PaidLine } from "./finalize-core";
import { addDays, termsDays } from "./fulfilment-core";
import { MAX_BPS, refundReversalDelta } from "./money";

export interface ReserveLine extends PaidLine {
  processingFeeCents: number | null;
  /** Refunded so far, before tax. */
  refundedCents: number;
}

/** The two values a Super Admin confirms on the Policy page. Null while one isn't set. */
export interface ReservePolicy {
  bps: number | null;
  releaseDays: number | null;
}

/**
 * Reserve and new-seller values are in two places: the terms an order was sold under, and
 * the Policy page. Both have to have one, or the feature is off. When both do, the policy's
 * is used, except that a zero in the terms is a promise to keep nothing. The recommended
 * value is never used in place of a missing one.
 */
export function inForce(fromTerms: number | null, fromPolicy: number | null): number | null {
  if (fromTerms === null || fromPolicy === null) return null;
  return fromTerms === 0 ? 0 : fromPolicy;
}

/** What a line still earns the seller after its refunds. Never below zero. */
export function lineNetAfterRefunds(l: ReserveLine): number {
  const paidCents = l.grossCents - l.discountCents;
  const share = (cents: number) => (paidCents > 0 ? refundReversalDelta(cents, paidCents, 0, l.refundedCents) : 0);
  const ourDiscount = lineTerms(l).memberDiscountFundedBy === "SELLER" ? 0 : l.discountCents;
  return Math.max(0, lineNetCents(l) - l.refundedCents - share(ourDiscount) + share(l.platformFeeCents) + share(l.fixedFeeShareCents));
}

const whole = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * The reserve on one part of an order. Shipping isn't in it. A line whose terms name no rate,
 * or no time, adds nothing. While the policy isn't set the terms aren't even read. Once it
 * is, terms that can't be read throw: that must never pass for "no reserve agreed".
 */
export function reserveFor(lines: ReserveLine[], policy: ReservePolicy): number {
  if (policy.bps === null || policy.releaseDays === null) return 0;
  return lines.reduce((sum, l) => {
    const bps = inForce(whole(lineTerms(l).reserveBps), policy.bps);
    const days = inForce(termsDays(l.termsSnapshot, "reserveReleaseDays"), policy.releaseDays);
    // Zero days means nothing is kept.
    if (!bps || !days) return sum;
    if (bps > MAX_BPS) throw new RangeError("a reserve can't be more than everything");
    return sum + Math.floor((lineNetAfterRefunds(l) * bps) / MAX_BPS);
  }, 0);
}

/** The days start when the order becomes eligible for payout, not when it's paid. */
export const reserveReleaseAt = (payoutEligibleAt: Date, releaseDays: number): Date => addDays(payoutEligibleAt, releaseDays);

export interface ReserveAmounts {
  heldCents: number;
  consumedCents: number;
  releasedCents: number;
}

export const reserveLeft = (r: ReserveAmounts): number => r.heldCents - r.consumedCents - r.releasedCents;

/** How much of a cost the reserve covers. */
export const reserveCovers = (costCents: number, r: ReserveAmounts | null): number => (r ? Math.max(0, Math.min(costCents, reserveLeft(r))) : 0);

/** Extra days a new seller waits, or null when that's off. A part waits for any of its lines that name some. */
export function newSellerExtraDays(snapshots: unknown[], policyDays: number | null): number | null {
  const named = snapshots.map((s) => termsDays(s, "holdDaysNewSeller")).filter((d): d is number => d !== null);
  return inForce(named.length > 0 ? Math.max(...named) : null, policyDays);
}
