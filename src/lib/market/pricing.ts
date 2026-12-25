// Prices one cart: fees, shipping and what each seller nets. Pure: no imports.
// Integer cents and basis points only. Tax and promo discounts come from Stripe
// later. The fee and split rules repeat money.ts, and a unit test keeps the two
// in step.

const MAX_CENTS = 100_000_000;

export interface PricingTerms {
  takeRateBps: number;
  /** Per sub-order. Null means none. */
  fixedFeeCents: number | null;
  minFeeCents: number | null;
  maxFeeCents: number | null;
}

export interface PricingShippingProfile {
  id: string;
  flatRateCents: number;
  /** Null means shipping is never free. */
  freeOverCents: number | null;
}

export interface PricingLine {
  lineId: string;
  sellerId: string;
  quantity: number;
  unitPriceCents: number;
  terms: PricingTerms;
  /** Null means nothing is shipped. The caller must refuse goods that have no profile. */
  shippingProfile: PricingShippingProfile | null;
}

export interface PricedLine {
  lineId: string;
  sellerId: string;
  grossCents: number;
  /** Without the fixed fee share, because commission is capped at this. */
  platformFeeCents: number;
  fixedFeeShareCents: number;
}

export interface PricedSubOrder {
  sellerId: string;
  itemsCents: number;
  shippingCents: number;
  /** One entry per profile, even when it is free. */
  shippingCharges: { profileId: string; cents: number }[];
  /** Sum of the line fees, without the fixed fee. */
  platformFeeCents: number;
  fixedFeeCents: number;
  /** Goods + shipping - both fees. Never negative. */
  sellerNetBeforeProcessingCents: number;
}

export type PriceRefusal =
  | { code: "SELLER_NET_NEGATIVE"; sellerId: string }
  /** The fixed fee is charged once per seller, and this seller's items have terms that disagree on it. */
  | { code: "FIXED_FEE_CONFLICT"; sellerId: string }
  | { code: "AMOUNT_TOO_LARGE" };

export interface PricedCart {
  ok: true;
  /** In the order given. */
  lines: PricedLine[];
  /** In the order each seller first appears. */
  subOrders: PricedSubOrder[];
  subtotalCents: number;
  shippingCents: number;
  /** Before discount and tax. */
  totalCents: number;
}

export type PriceResult = PricedCart | { ok: false; refusal: PriceRefusal };

function assertWhole(value: number, min: number, max: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(name + " must be a whole number from " + min + " to " + max);
}

/** Half-up, then the minimum and maximum (the maximum wins), then never more than the line itself. */
function lineFee(grossCents: number, t: PricingTerms): number {
  let fee = Math.floor((grossCents * t.takeRateBps + 5000) / 10000);
  if (t.minFeeCents !== null) fee = Math.max(fee, t.minFeeCents);
  if (t.maxFeeCents !== null) fee = Math.min(fee, t.maxFeeCents);
  return Math.min(fee, grossCents);
}

/** Largest remainder by line amount. Ties go to the smaller line id. If every line is free, they share equally. */
function splitByGross(total: number, lines: { lineId: string; grossCents: number }[]): number[] {
  const allFree = lines.every((l) => l.grossCents === 0);
  const weights = lines.map((l) => BigInt(allFree ? 1 : l.grossCents));
  const sum = weights.reduce((a, w) => a + w, BigInt(0));
  const parts = weights.map((w) => Number((BigInt(total) * w) / sum));
  const rests = weights.map((w) => (BigInt(total) * w) % sum);
  const left = total - parts.reduce((a, p) => a + p, 0);
  const order = lines.map((_, i) => i).sort((a, b) => (rests[a] !== rests[b] ? (rests[a] > rests[b] ? -1 : 1) : lines[a].lineId < lines[b].lineId ? -1 : 1));
  for (const i of order.slice(0, left)) parts[i] += 1;
  return parts;
}

function checkLine(l: PricingLine): void {
  assertWhole(l.quantity, 1, MAX_CENTS, "quantity");
  assertWhole(l.unitPriceCents, 0, MAX_CENTS, "unit price");
  assertWhole(l.terms.takeRateBps, 0, 10_000, "take rate");
  for (const [name, v] of [["fixed fee", l.terms.fixedFeeCents], ["minimum fee", l.terms.minFeeCents], ["maximum fee", l.terms.maxFeeCents]] as const) {
    if (v !== null) assertWhole(v, 0, MAX_CENTS, name);
  }
  if (l.shippingProfile) {
    assertWhole(l.shippingProfile.flatRateCents, 0, MAX_CENTS, "shipping rate");
    if (l.shippingProfile.freeOverCents !== null) assertWhole(l.shippingProfile.freeOverCents, 0, MAX_CENTS, "free shipping amount");
  }
}

/** Each profile is charged once. Free shipping looks at everything bought from the seller, before any discount. */
function shippingFor(lines: PricingLine[], itemsCents: number): PricedSubOrder["shippingCharges"] {
  const profiles = new Map<string, PricingShippingProfile>();
  for (const { shippingProfile: p } of lines) {
    if (!p) continue;
    const seen = profiles.get(p.id);
    if (seen && (seen.flatRateCents !== p.flatRateCents || seen.freeOverCents !== p.freeOverCents)) throw new RangeError("shipping profile " + p.id + " was given with different rates");
    profiles.set(p.id, p);
  }
  return [...profiles.values()].map((p) => ({ profileId: p.id, cents: p.freeOverCents !== null && itemsCents >= p.freeOverCents ? 0 : p.flatRateCents }));
}

/** Throws on malformed input. A cart that is well formed but can't be sold comes back as a refusal. */
export function priceCart({ lines }: { lines: PricingLine[] }): PriceResult {
  if (lines.length === 0) throw new RangeError("a cart needs at least one line");
  if (new Set(lines.map((l) => l.lineId)).size !== lines.length) throw new RangeError("line ids must be unique");
  const bySeller = new Map<string, PricingLine[]>();
  for (const l of lines) {
    checkLine(l);
    bySeller.set(l.sellerId, [...(bySeller.get(l.sellerId) ?? []), l]);
  }
  const refuse = (refusal: PriceRefusal): PriceResult => ({ ok: false, refusal });

  const priced = new Map<string, PricedLine>();
  const subOrders: PricedSubOrder[] = [];
  let subtotalCents = 0;
  let shippingCents = 0;
  for (const [sellerId, own] of bySeller) {
    const gross = own.map((l) => ({ lineId: l.lineId, grossCents: l.unitPriceCents * l.quantity }));
    const itemsCents = gross.reduce((a, l) => a + l.grossCents, 0);
    if (itemsCents > MAX_CENTS) return refuse({ code: "AMOUNT_TOO_LARGE" });

    const fixedFees = new Set(own.map((l) => l.terms.fixedFeeCents ?? 0));
    if (fixedFees.size > 1) return refuse({ code: "FIXED_FEE_CONFLICT", sellerId });
    const [fixedFeeCents] = fixedFees;

    const fees = own.map((l, i) => lineFee(gross[i].grossCents, l.terms));
    const platformFeeCents = fees.reduce((a, f) => a + f, 0);
    const shippingCharges = shippingFor(own, itemsCents);
    const sellerShipping = shippingCharges.reduce((a, c) => a + c.cents, 0);
    const net = itemsCents + sellerShipping - platformFeeCents - fixedFeeCents;
    if (net < 0) return refuse({ code: "SELLER_NET_NEGATIVE", sellerId });

    const shares = splitByGross(fixedFeeCents, gross);
    gross.forEach((l, i) => priced.set(l.lineId, { ...l, sellerId, platformFeeCents: fees[i], fixedFeeShareCents: shares[i] }));
    subOrders.push({ sellerId, itemsCents, shippingCents: sellerShipping, shippingCharges, platformFeeCents, fixedFeeCents, sellerNetBeforeProcessingCents: net });
    subtotalCents += itemsCents;
    shippingCents += sellerShipping;
  }
  const totalCents = subtotalCents + shippingCents;
  if (totalCents > MAX_CENTS) return refuse({ code: "AMOUNT_TOO_LARGE" });
  return { ok: true, lines: lines.map((l) => priced.get(l.lineId)!), subOrders, subtotalCents, shippingCents, totalCents };
}

/**
 * What a seller is owed for a sub-order once the processing fee is known.
 * Commission isn't here because the platform pays it out of its own fee. This
 * can go below zero, and the ledger, not this figure, decides a payout.
 */
export function sellerOwedCents(input: {
  sellerNetBeforeProcessingCents: number;
  processingFeeCents: number;
  processingPaidBy: "SELLER" | "PLATFORM";
  discountCents: number;
  discountFundedBy: "SELLER" | "PLATFORM";
}): number {
  return (
    input.sellerNetBeforeProcessingCents -
    (input.processingPaidBy === "SELLER" ? input.processingFeeCents : 0) -
    (input.discountFundedBy === "SELLER" ? input.discountCents : 0)
  );
}
