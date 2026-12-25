// Who may earn commission on a marketplace sale, and how much. Pure: no imports.
//
// Owner rule (2026-12-24): a seller never earns commission on their own
// listings. That covers the seller's owner, everyone on the seller's team, and
// anyone paid through the same Stripe account. Their codes still earn on other
// sellers' items. The buyer keeps the discount when commission is blocked.

export type SelfDealingReason = "SELLER_OWNER" | "SELLER_MEMBER" | "SHARED_PAYOUT_ACCOUNT";
export type CommissionBlockReason = SelfDealingReason | "SELF_REFERRAL" | "NO_RULE" | "RULE_NOT_PERCENTAGE";

export interface GuardSeller {
  ownerUserId: string;
  memberUserIds: string[];
  stripeAccountId: string | null;
}

export interface GuardAffiliate {
  affiliateUserId: string;
  affiliateStripeConnectId: string | null;
}

export interface CommissionInput extends GuardAffiliate {
  buyerUserId: string | null;
  seller: GuardSeller;
  /** The MARKET-scoped rule. Null when the affiliate has none. */
  rule: { type: "PERCENTAGE" | "FLAT"; rateBps: number } | null;
  /** The platform fee on this line. Commission is paid out of it, so it can never be more. */
  feeCents: number;
  /** List price times quantity for this line. */
  listCents: number;
  /**
   * commissionCapBps is in basis points of the line's LIST price, not of the
   * fee: cap = floor(listCents * capBps / 10000). Null means no extra cap.
   */
  terms: { commissionCapBps: number | null };
}

export type CommissionDecision =
  | { allowed: true; commissionCents: number; blockedReason: null }
  | { allowed: false; commissionCents: 0; blockedReason: CommissionBlockReason };

const accountKey = (id: string | null): string => (id ?? "").trim().toLowerCase();

/** The part of the rule about who the affiliate is to the seller. Re-run at approval, because teams and payout accounts change. */
export function selfDealingReason(affiliate: GuardAffiliate, seller: GuardSeller): SelfDealingReason | null {
  if (affiliate.affiliateUserId === seller.ownerUserId) return "SELLER_OWNER";
  if (seller.memberUserIds.includes(affiliate.affiliateUserId)) return "SELLER_MEMBER";
  const account = accountKey(affiliate.affiliateStripeConnectId);
  if (account !== "" && account === accountKey(seller.stripeAccountId)) return "SHARED_PAYOUT_ACCOUNT";
  return null;
}

function assertWhole(value: number, max: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(name + " must be a whole number between 0 and " + max);
  }
}

const shareOf = (cents: number, bps: number): number => Math.floor((cents * bps) / 10_000);

export function evaluateCommission(input: CommissionInput): CommissionDecision {
  const { rule, terms } = input;
  assertWhole(input.listCents, 100_000_000, "listCents");
  assertWhole(input.feeCents, 100_000_000, "feeCents");
  if (terms.commissionCapBps !== null) assertWhole(terms.commissionCapBps, 10_000, "commissionCapBps");

  const blocked = (blockedReason: CommissionBlockReason): CommissionDecision => ({ allowed: false, commissionCents: 0, blockedReason });
  const self = selfDealingReason(input, input.seller);
  if (self) return blocked(self);
  if (input.buyerUserId !== null && input.buyerUserId === input.affiliateUserId) return blocked("SELF_REFERRAL");
  if (!rule) return blocked("NO_RULE");
  if (rule.type !== "PERCENTAGE") return blocked("RULE_NOT_PERCENTAGE");
  assertWhole(rule.rateBps, 10_000, "rateBps");

  let commissionCents = Math.min(shareOf(input.listCents, rule.rateBps), input.feeCents);
  if (terms.commissionCapBps !== null) commissionCents = Math.min(commissionCents, shareOf(input.listCents, terms.commissionCapBps));
  return { allowed: true, commissionCents, blockedReason: null };
}

/** For the admin check tool: a code buyers can't use earns nothing, whatever the guard says. The guard's own reason comes first. */
export function codeCheckReason<R extends string>(guardReason: R | null, codeUsable: boolean): R | "CODE_NOT_USABLE" | null {
  return guardReason ?? (codeUsable ? null : "CODE_NOT_USABLE");
}

/**
 * CommissionRule stores a percentage as a fraction ("0.05" is 5%). Converts it
 * to basis points from the decimal text, so no float is involved. The column
 * keeps four decimals, which is exact; longer input rounds half up. Returns
 * null for anything that isn't between 0% and 100%.
 */
export function rateToBps(rate: string): number | null {
  const m = /^(\d{1,4})(?:\.(\d{1,30}))?$/.exec(rate.trim());
  if (!m) return null;
  const digits = (m[2] ?? "").padEnd(5, "0");
  const bps = Number(m[1]) * 10_000 + Number(digits.slice(0, 4)) + (digits[4] >= "5" ? 1 : 0);
  return bps <= 10_000 ? bps : null;
}

/** Whole cents as decimal text ("1234" cents is "12.34"), for the existing Decimal dollar columns. */
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError("cents must be a whole number");
  const abs = String(Math.abs(cents)).padStart(3, "0");
  return (cents < 0 ? "-" : "") + abs.slice(0, -2) + "." + abs.slice(-2);
}
