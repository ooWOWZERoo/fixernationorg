// The authoritative cart quote. The client sends ids and quantities, and everything
// else is read here. Checkout runs the same function inside its transaction.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { PROMO_CODE_INVALID_MESSAGE, normalizePromoCode, validatePromoCode } from "@/lib/promo-codes";
import { normalizeMarketCartItems, type MarketCartItem } from "./cart-core";
import {
  STRIPE_MIN_CHARGE_CENTS, UNAVAILABLE, discountCart, lineProblem, parseDiscount, priceRefusalMessage, publicLine, sellerFundedDiscountCents,
  type Discount, type DiscountedCart, type LineProblem, type PublicQuote, type QuotedItem,
} from "./checkout-core";
import { BuyerError, TermsNotConfiguredError } from "./errors";
import { marketEnv } from "./flags";
import { isProduction } from "./flags-core";
import { priceCart, type PricedCart } from "./pricing";
import { returnText, returnTermsOf } from "./return-terms";
import { hashTermsSnapshot, withReturnTerms, type LineTerms } from "./terms-snapshot";
import { resolveLineTerms } from "./terms-store";

const VARIANT_SELECT = {
  id: true, label: true, sku: true, priceCents: true, stockQty: true, reservedQty: true, active: true,
  listing: {
    select: {
      id: true, sellerId: true, categoryId: true, type: true, status: true, title: true, slug: true, priceCents: true, currency: true, taxCode: true, handlingDays: true,
      returnsAccepted: true, returnWindowDays: true, returnShippingPaidBy: true, restockingFeeBps: true, returnNote: true,
      _count: { select: { variants: { where: { active: true } } } },
      media: { where: { kind: "IMAGE" }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 1, select: { url: true } },
      category: { select: { active: true, taxCode: true, parent: { select: { active: true, taxCode: true } } } },
      shippingProfile: { select: { id: true, sellerId: true, name: true, flatRateCents: true, freeOverCents: true, handlingDays: true, shipFromZip: true } },
      seller: {
        select: {
          id: true, displayName: true, status: true, tier: true, isTest: true, ownerUserId: true, agreementAcceptedVersion: true,
          stripeAccountId: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: true, stripeSyncedAt: true, stripeSimulated: true,
          members: { select: { userId: true } },
        },
      },
    },
  },
} satisfies Prisma.MarketListingVariantSelect;

export type QuotedVariant = Prisma.MarketListingVariantGetPayload<{ select: typeof VARIANT_SELECT }>;

export interface Promo {
  code: string;
  couponId: string;
  affiliateId: string;
  discount: Discount;
}

/** Null for no code. Throws for a code that can't be used, so nobody pays full price by surprise. */
export async function loadPromo(raw: string | null | undefined): Promise<Promo | null> {
  const code = normalizePromoCode(raw);
  if (!code) return null;
  const valid = await validatePromoCode(code);
  const row = valid && (await db.promoCode.findUnique({ where: { code }, select: { discountType: true, discountValue: true } }));
  const discount = row && parseDiscount(row.discountType, String(row.discountValue));
  if (!valid || !discount) throw new BuyerError("promo_invalid", PROMO_CODE_INVALID_MESSAGE, 400);
  return { code: valid.code, couponId: valid.stripeCouponId, affiliateId: valid.affiliateId, discount };
}

export interface QuoteLine extends MarketCartItem {
  item: QuotedItem | null;
  problem: LineProblem | null;
}

export interface SellableLine {
  quantity: number;
  item: QuotedItem;
  variant: QuotedVariant;
  terms: LineTerms;
}

/** A cart that can be sold as it is. `lines` match `cart.lines` by position. */
export interface SellableCart {
  lines: SellableLine[];
  cart: PricedCart;
  discounted: DiscountedCart;
}

export interface MarketQuote {
  lines: QuoteLine[];
  /** A problem with the cart as a whole. */
  problem: string | null;
  promo: Promo | null;
  promoProblem: string | null;
  /** Null while any problem is left. */
  sellable: SellableCart | null;
}

export interface QuoteContext {
  buyerId: string | null;
  simulated: boolean;
  promo: Promo | null;
  now: Date;
  client?: Prisma.TransactionClient;
}

export async function quoteMarketCart(input: unknown, ctx: QuoteContext): Promise<MarketQuote> {
  const items = normalizeMarketCartItems(input);
  if (!items) throw new BuyerError("cart_invalid", "Something in your cart isn't right. You can have 20 different items and up to 20 of each.", 400);
  if (items.length === 0) throw new BuyerError("cart_empty", "Your cart is empty.", 400);
  const client = ctx.client ?? db;

  const rows = await client.marketListingVariant.findMany({ where: { id: { in: items.map((i) => i.variantId) } }, select: VARIANT_SELECT });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const accounts = ctx.buyerId
    ? await client.affiliateAssignment.findMany({ where: { userId: ctx.buyerId, stripeConnectId: { not: null } }, select: { stripeConnectId: true } })
    : [];
  const viewer = {
    buyerId: ctx.buyerId,
    buyerPayoutAccounts: accounts.map((a) => a.stripeConnectId).filter((a): a is string => a !== null),
    production: isProduction(marketEnv()),
    simulated: ctx.simulated,
  };

  const lines: QuoteLine[] = items.map(({ variantId, quantity }) => {
    const v = byId.get(variantId);
    if (!v) return { variantId, quantity, item: null, problem: UNAVAILABLE };
    const { listing } = v;
    const { seller } = listing;
    return {
      variantId,
      quantity,
      item: {
        variantId, quantity,
        title: listing.title,
        option: listing._count.variants > 1 ? v.label : null,
        slug: listing.slug,
        imageUrl: listing.media[0]?.url ?? null,
        sellerId: seller.id,
        sellerName: seller.displayName,
        unitPriceCents: v.priceCents ?? listing.priceCents,
        returns: returnText(returnTermsOf(listing)),
      },
      problem: lineProblem(
        { quantity, variant: v, listing, category: listing.category, shippingProfile: listing.shippingProfile, seller: { ...seller, memberUserIds: seller.members.map((m) => m.userId) } },
        viewer,
      ),
    };
  });
  const blocked = (over: Partial<MarketQuote> = {}): MarketQuote => ({ lines, problem: null, promo: null, promoProblem: null, sellable: null, ...over });
  if (lines.some((l) => l.problem)) return blocked();

  const sellable: SellableLine[] = [];
  for (const { variantId, quantity, item } of lines) {
    const variant = byId.get(variantId)!;
    const terms = withReturnTerms(await resolveLineTerms({ seller: variant.listing.seller, listing: variant.listing, at: ctx.now }, client), returnTermsOf(variant.listing));
    sellable.push({ quantity, item: item!, variant, terms });
  }
  const priced = priceCart({
    lines: sellable.map((l) => {
      const { terms } = l.terms.snapshot;
      // GLOBAL terms always set a rate. If one is ever missing, never guess it.
      if (terms.takeRateBps === null) throw new TermsNotConfiguredError();
      return {
        lineId: l.variant.id, sellerId: l.item.sellerId, quantity: l.quantity, unitPriceCents: l.item.unitPriceCents,
        terms: { ...terms, takeRateBps: terms.takeRateBps }, shippingProfile: l.variant.listing.shippingProfile,
      };
    }),
  });
  if (!priced.ok) {
    const names = new Map(sellable.map((l) => [l.item.sellerId, l.item.sellerName]));
    return blocked({ problem: priceRefusalMessage(priced.refusal, (id) => names.get(id) ?? "this seller") });
  }
  if (priced.totalCents < STRIPE_MIN_CHARGE_CENTS) return blocked({ problem: "Card payments start at $0.50. Add something else to go on." });

  const full: SellableCart = { lines: sellable, cart: priced, discounted: discountCart(priced, null) };
  if (!ctx.promo) return blocked({ sellable: full });
  const withPromo: SellableCart = { ...full, discounted: discountCart(priced, ctx.promo.discount) };
  const promoProblem = discountProblem(withPromo);
  return promoProblem ? blocked({ sellable: full, promoProblem }) : blocked({ sellable: withPromo, promo: ctx.promo });
}

/** The options that have too little free stock. Some of it may be held by a checkout that's over. */
export function shortVariantIds(q: MarketQuote): string[] {
  return q.lines.filter((l) => l.problem?.code === "SOLD_OUT" || l.problem?.code === "NOT_ENOUGH").map((l) => l.variantId);
}

/** A code can't make the order free, because sellers are paid out of the charge, and it can't leave a seller owing money. */
function discountProblem(s: SellableCart): string | null {
  if (s.discounted.totalCents < STRIPE_MIN_CHARGE_CENTS) return "That code takes too much off this order. Leave the code out, or add something else.";
  const short = s.cart.subOrders.some((sub) => sub.sellerNetBeforeProcessingCents < sellerPaysForDiscount(s, sub.sellerId));
  return short ? "That code can't be used with these items." : null;
}

export function sellerPaysForDiscount(s: SellableCart, sellerId: string): number {
  const lines = s.lines
    .map((l, i) => ({ sellerId: l.item.sellerId, discountCents: s.discounted.lineDiscountCents[i], fundedBy: l.terms.snapshot.terms.memberDiscountFundedBy }))
    .filter((l) => l.sellerId === sellerId);
  return sellerFundedDiscountCents(lines, shippingDiscountFor(s, sellerId));
}

export function shippingDiscountFor(s: SellableCart, sellerId: string): number {
  return s.discounted.shipping.filter((c) => c.sellerId === sellerId).reduce((a, c) => a + c.discountCents, 0);
}

/** Changes when a seller changes the return terms of anything in the cart, so nobody buys under terms they weren't shown. */
export const returnsHash = (s: SellableCart): string => hashTermsSnapshot(s.lines.map((l) => [l.variant.id, l.terms.snapshot.returns ?? null]));

export function publicQuote(q: MarketQuote): PublicQuote {
  const s = q.sellable;
  const names = new Map(s?.lines.map((l) => [l.item.sellerId, l.item.sellerName]));
  return {
    lines: q.lines.map(publicLine),
    problem: q.problem,
    promoCode: q.promo?.code ?? null,
    promoProblem: q.promoProblem,
    returnsHash: s && returnsHash(s),
    totals: s && {
      subtotalCents: s.cart.subtotalCents,
      shipping: s.cart.subOrders.map((o) => ({ sellerName: names.get(o.sellerId) ?? "", cents: o.shippingCents })),
      shippingCents: s.cart.shippingCents,
      discountCents: s.discounted.discountCents,
      totalCents: s.discounted.totalCents,
    },
  };
}
