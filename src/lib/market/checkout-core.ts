// Checkout rules: who can buy what, how a discount is spread, and what the buyer may see.
// No database, so it can be unit tested. quote.ts and checkout.ts do the reading and writing.
import { selfDealingReason, type GuardSeller } from "./commission-guard";
import { allocateLargestRemainder } from "./money";
import { connectView, type ConnectFields } from "./onboarding";
import type { PriceRefusal, PricedCart } from "./pricing";
import type { ReturnText } from "./return-terms";
import { safeImageUrl, stockView } from "./storefront-core";

/** Stripe won't take a US card payment smaller than this. */
export const STRIPE_MIN_CHARGE_CENTS = 50;

// ---- can this line be bought ----------------------------------------------

export type LineProblemCode =
  | "UNAVAILABLE" | "SERVICE" | "DIGITAL" | "CURRENCY" | "SELLER_NOT_READY" | "NO_SHIPPING" | "OWN_LISTING" | "SOLD_OUT" | "NOT_ENOUGH";

export interface LineProblem {
  code: LineProblemCode;
  message: string;
}

export interface CheckoutSeller extends ConnectFields, GuardSeller {
  id: string;
  status: string;
  isTest: boolean;
  agreementAcceptedVersion: number | null;
}

export interface CheckoutCandidate {
  quantity: number;
  variant: { active: boolean; stockQty: number | null; reservedQty: number };
  listing: { status: string; type: "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE"; currency: string };
  category: { active: boolean; parent: { active: boolean } | null };
  shippingProfile: { sellerId: string } | null;
  seller: CheckoutSeller;
}

export interface CheckoutViewer {
  /** Null while browsing signed out. Checkout itself always has a buyer. */
  buyerId: string | null;
  /** Payout accounts the buyer is paid through as an affiliate. */
  buyerPayoutAccounts: string[];
  production: boolean;
  /** True when payments are simulated. */
  simulated: boolean;
}

const problem = (code: LineProblemCode, message: string): LineProblem => ({ code, message });
export const UNAVAILABLE = problem("UNAVAILABLE", "This item isn't for sale any more. Remove it to go on.");

/** Null when the line can be bought. The first problem found is the one shown. */
export function lineProblem(c: CheckoutCandidate, v: CheckoutViewer): LineProblem | null {
  const { listing, seller } = c;
  const categoryOpen = c.category.active && (c.category.parent === null || c.category.parent.active);
  if (listing.status !== "APPROVED" || seller.status !== "ACTIVE" || !c.variant.active || !categoryOpen) return UNAVAILABLE;
  if (seller.isTest && v.production) return UNAVAILABLE;
  if (listing.type === "SERVICE") return problem("SERVICE", "Services can't go through the cart. Remove this to go on.");
  if (listing.type === "GOODS_DIGITAL") return problem("DIGITAL", "Digital items can't be bought yet. Remove this to go on.");
  if (listing.currency.toLowerCase() !== "usd") return problem("CURRENCY", "This item isn't priced in US dollars, so it can't be bought here.");
  if (connectView(seller).state !== "ready" || seller.agreementAcceptedVersion === null || seller.stripeSimulated !== v.simulated) {
    return problem("SELLER_NOT_READY", "This seller can't take orders right now. Remove this to go on.");
  }
  if (!c.shippingProfile || c.shippingProfile.sellerId !== seller.id) return problem("NO_SHIPPING", "The seller hasn't set a shipping price for this item, so it can't be bought yet.");
  if (v.buyerId !== null && isOwnListing(v.buyerId, v.buyerPayoutAccounts, seller)) return problem("OWN_LISTING", "This comes from your own shop, so you can't buy it.");
  const { stockQty, reservedQty } = c.variant;
  const stock = stockView(stockQty, reservedQty);
  if (stock.state === "out") return problem("SOLD_OUT", "Sold out. Remove this to go on.");
  if (stockQty !== null && stockQty - reservedQty < c.quantity) {
    return problem("NOT_ENOUGH", stock.left === null ? "There aren't that many left. Pick a smaller number." : "Only " + stock.left + " left. Pick a smaller number.");
  }
  return null;
}

/** The owner, the team, and anyone paid through the seller's account (approved rules, Q9). */
export function isOwnListing(buyerId: string, buyerPayoutAccounts: string[], seller: GuardSeller): boolean {
  const accounts = buyerPayoutAccounts.length > 0 ? buyerPayoutAccounts : [null];
  return accounts.some((affiliateStripeConnectId) => selfDealingReason({ affiliateUserId: buyerId, affiliateStripeConnectId }, seller) !== null);
}

/** Why a cart of good lines still can't be sold together. */
export function priceRefusalMessage(refusal: PriceRefusal, sellerName: (sellerId: string) => string): string {
  if (refusal.code === "AMOUNT_TOO_LARGE") return "This order is too large for one checkout. Split it into smaller orders.";
  if (refusal.code === "FIXED_FEE_CONFLICT") return "Some items from " + sellerName(refusal.sellerId) + " can't be bought together. Put them in separate orders.";
  return "These items from " + sellerName(refusal.sellerId) + " can't be checked out right now. Remove them to go on.";
}

/** The listing's own tax code, then its category's, then the parent category's. */
export function taxCodeFor(listing: { taxCode: string | null; category: { taxCode: string | null; parent: { taxCode: string | null } | null } }): string | null {
  return listing.taxCode ?? listing.category.taxCode ?? listing.category.parent?.taxCode ?? null;
}

// ---- discounts -------------------------------------------------------------

export interface Discount {
  kind: "PERCENTAGE" | "FLAT";
  /** Hundredths: basis points for a percentage, cents for a flat amount. */
  hundredths: number;
}

/** Reads the stored discount from its decimal text, so no float is involved. Null when it isn't a usable discount. */
export function parseDiscount(type: string, value: string): Discount | null {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m || (type !== "PERCENTAGE" && type !== "FLAT")) return null;
  const hundredths = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  if (hundredths === 0 || (type === "PERCENTAGE" && hundredths > 10_000)) return null;
  return { kind: type, hundredths };
}

export interface DiscountedShipping {
  sellerId: string;
  profileId: string;
  cents: number;
  discountCents: number;
}

export interface DiscountedCart {
  discountCents: number;
  /** In the order of cart.lines. */
  lineDiscountCents: number[];
  /** Paid shipping only, one entry per seller and profile. Free shipping isn't charged, so it isn't here. */
  shipping: DiscountedShipping[];
  /** After the discount, before tax. */
  totalCents: number;
}

/**
 * Spreads a discount over the whole order, shipping included, because that is how
 * Stripe applies a coupon to a checkout. This is what we expect. The amounts
 * Stripe reports once the order is paid are the ones that count.
 */
export function discountCart(cart: PricedCart, discount: Discount | null): DiscountedCart {
  const charges = cart.subOrders.flatMap((s) => s.shippingCharges.filter((c) => c.cents > 0).map((c) => ({ sellerId: s.sellerId, ...c })));
  const wanted = discount === null ? 0 : discount.kind === "FLAT" ? discount.hundredths : Math.floor((cart.totalCents * discount.hundredths + 5000) / 10_000);
  const discountCents = Math.min(wanted, cart.totalCents);
  const parts = allocateLargestRemainder(discountCents, [...cart.lines.map((l) => l.grossCents), ...charges.map((c) => c.cents)]);
  return {
    discountCents,
    lineDiscountCents: parts.slice(0, cart.lines.length),
    shipping: charges.map((c, i) => ({ ...c, discountCents: parts[cart.lines.length + i] })),
    totalCents: cart.totalCents - discountCents,
  };
}

/**
 * How much of one seller's discount the seller pays for (R12). Each item follows
 * its own terms, and Fixer Nation pays unless they say SELLER. Shipping has no terms of its own, so the seller carries that
 * part only when every item says so.
 */
export function sellerFundedDiscountCents(lines: { discountCents: number; fundedBy: "SELLER" | "PLATFORM" | null }[], shippingDiscountCents: number): number {
  const items = lines.reduce((a, l) => a + (l.fundedBy === "SELLER" ? l.discountCents : 0), 0);
  return items + (lines.every((l) => l.fundedBy === "SELLER") ? shippingDiscountCents : 0);
}

// ---- what the buyer sees ----------------------------------------------------

export interface PublicQuoteLine {
  variantId: string;
  quantity: number;
  /** Everything below is null for an item that's gone, so nothing about it leaks. */
  title: string | null;
  option: string | null;
  slug: string | null;
  imageUrl: string | null;
  sellerName: string | null;
  unitPriceCents: number | null;
  grossCents: number | null;
  /** The seller's own return terms, in words. Null when they haven't set any. */
  returns: ReturnText | null;
  problem: string | null;
}

export interface PublicQuoteTotals {
  subtotalCents: number;
  shipping: { sellerName: string; cents: number }[];
  shippingCents: number;
  discountCents: number;
  /** Before tax. */
  totalCents: number;
}

/** Sent to the browser. No fees, no seller earnings, no terms and no stock counts. */
export interface PublicQuote {
  lines: PublicQuoteLine[];
  problem: string | null;
  promoCode: string | null;
  promoProblem: string | null;
  /** Sent back at checkout, to be sure the return terms are still the ones on the page. */
  returnsHash: string | null;
  /** Null until every problem is fixed. */
  totals: PublicQuoteTotals | null;
}

export interface QuotedItem {
  variantId: string;
  quantity: number;
  title: string;
  /** Null when the listing has a single option. */
  option: string | null;
  slug: string;
  imageUrl: string | null;
  sellerId: string;
  sellerName: string;
  unitPriceCents: number;
  returns: ReturnText | null;
}

/** Copies fields one by one, so nothing added to a quote later can reach the browser by accident. */
export function publicLine(line: { variantId: string; quantity: number; item: QuotedItem | null; problem: LineProblem | null }): PublicQuoteLine {
  const i = line.problem?.code === "UNAVAILABLE" ? null : line.item;
  return {
    variantId: line.variantId,
    quantity: line.quantity,
    title: i?.title ?? null,
    option: i?.option ?? null,
    slug: i?.slug ?? null,
    imageUrl: safeImageUrl(i?.imageUrl),
    sellerName: i?.sellerName ?? null,
    unitPriceCents: i?.unitPriceCents ?? null,
    grossCents: i ? i.unitPriceCents * line.quantity : null,
    returns: i?.returns ?? null,
    problem: line.problem?.message ?? null,
  };
}
