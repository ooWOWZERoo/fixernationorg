// Starts a marketplace checkout: the order is saved and its stock held first, and only
// then is Stripe asked for a payment page.
import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { loadCommissionContext } from "./commission";
import { evaluateCommission } from "./commission-guard";
import { errorKind } from "./connect-errors";
import { acceptBuyerTerms } from "./documents";
import { BuyerError } from "./errors";
import { checkoutExpiresAt } from "./gateway/checkout";
import { idempotencyKeyFor } from "./gateway/guards";
import type { CheckoutLineInput, StripeGateway } from "./gateway/types";
import { reserveVariantStock } from "./listing-stock";
import { sellerOwedCents } from "./pricing";
import { loadPromo, quoteMarketCart, sellerPaysForDiscount, shippingDiscountFor, type Promo, type SellableCart } from "./quote";
import { closeOpenPayment, releaseExpiredReservations } from "./reservations";
import { stripeReturnOrigin } from "./return-origin";
import { getMarketRules } from "./rules";

/** Stripe's tax code for shipping. */
const SHIPPING_TAX_CODE = "txcd_92010001";
/** How many overdue checkouts a buyer waits for us to clear before their own starts. */
const LAZY_RELEASE_LIMIT = 5;

export interface StartCheckoutInput {
  items: unknown;
  promoCode: string | null;
  terms: { documentId: string; bodyHash: string };
  buyer: { id: string; email: string | null };
  by: AuditBy;
  userAgent: string | null;
}

export interface StartCheckoutDeps {
  gateway: StripeGateway;
  automaticTax: boolean;
  now?: Date;
}

/** Why this code earns no commission on the line, for the record. Decided again, for real, when the order is paid. */
async function commissionNote(tx: Prisma.TransactionClient, promo: Promo, buyerId: string, s: SellableCart, i: number): Promise<string | null> {
  const line = s.lines[i];
  const c = await loadCommissionContext(tx, { affiliateId: promo.affiliateId, sellerId: line.item.sellerId });
  if (!c.affiliate) return "AFFILIATE_NOT_ACTIVE";
  return evaluateCommission({
    ...c.affiliate, buyerUserId: buyerId, seller: c.seller, rule: c.rule,
    feeCents: s.cart.lines[i].platformFeeCents, listCents: s.cart.lines[i].grossCents,
    terms: { commissionCapBps: line.terms.snapshot.terms.commissionCapBps },
  }).blockedReason;
}

/** The rows for one seller's part of the order. */
async function subOrderData(tx: Prisma.TransactionClient, s: SellableCart, sellerId: string, promo: Promo | null, buyerId: string) {
  const priced = s.cart.subOrders.find((o) => o.sellerId === sellerId)!;
  const own = s.lines.map((line, i) => ({ line, i })).filter(({ line }) => line.item.sellerId === sellerId);
  const shippingDiscountCents = shippingDiscountFor(s, sellerId);
  // Each profile once, with what the buyer pays for it.
  const profiles = priced.shippingCharges.map((c) => ({
    ...own.map(({ line }) => line.variant.listing.shippingProfile!).find((p) => p.id === c.profileId)!,
    chargedCents: c.cents,
  }));
  const lines = [];
  for (const { line, i } of own) {
    const p = s.cart.lines[i];
    const { listing } = line.variant;
    lines.push({
      listingId: listing.id,
      variantId: line.variant.id,
      titleSnapshot: line.item.option ? line.item.title + " (" + line.item.option + ")" : line.item.title,
      skuSnapshot: line.variant.sku,
      type: listing.type,
      quantity: line.quantity,
      unitPriceCents: line.item.unitPriceCents,
      grossCents: p.grossCents,
      discountCents: s.discounted.lineDiscountCents[i],
      platformFeeCents: p.platformFeeCents,
      fixedFeeShareCents: p.fixedFeeShareCents,
      commissionAffiliateId: promo?.affiliateId ?? null,
      commissionBlockedReason: promo && (await commissionNote(tx, promo, buyerId, s, i)),
      termsSnapshot: line.terms.snapshot as unknown as Prisma.InputJsonValue,
      termsHash: line.terms.termsHash,
    });
  }
  return {
    sellerId,
    itemsCents: priced.itemsCents,
    shippingCents: priced.shippingCents,
    // The whole discount on this seller's part. shippingDiscountCents says how much of it is shipping.
    discountCents: lines.reduce((a, l) => a + l.discountCents, 0) + shippingDiscountCents,
    shippingDiscountCents,
    platformFeeCents: priced.platformFeeCents,
    fixedFeeCents: priced.fixedFeeCents,
    // Shown to people, never used to pay. The processing fee isn't known yet.
    sellerNetCents: sellerOwedCents({
      sellerNetBeforeProcessingCents: priced.sellerNetBeforeProcessingCents,
      processingFeeCents: 0, processingPaidBy: "SELLER",
      discountCents: sellerPaysForDiscount(s, sellerId), discountFundedBy: "SELLER",
    }),
    shippingProfileSnapshot: profiles as unknown as Prisma.InputJsonValue,
    handlingDays: Math.max(...own.map(({ line }) => line.variant.listing.handlingDays ?? line.variant.listing.shippingProfile!.handlingDays)),
    lines: { create: lines },
  };
}

const ORDER_INCLUDE = { subOrders: { include: { lines: true, seller: { select: { displayName: true } } } }, payments: true } satisfies Prisma.MarketOrderInclude;

/** Everything the order needs, saved together or not at all. */
async function createOrder(input: StartCheckoutInput, deps: StartCheckoutDeps, promo: Promo | null, now: Date, expiresAt: Date) {
  const simulated = deps.gateway.kind === "simulated";
  return db.$transaction(async (tx) => {
    const quote = await quoteMarketCart(input.items, { buyerId: input.buyer.id, simulated, promo, now, client: tx });
    if (quote.promoProblem) throw new BuyerError("promo_unusable", quote.promoProblem);
    const s = quote.sellable;
    if (!s) {
      const first = quote.lines.find((l) => l.problem);
      throw new BuyerError("cart_changed", quote.problem ?? (first?.item && first.problem?.code !== "UNAVAILABLE" ? first.item.title + ": " : "") + (first?.problem?.message ?? "Your cart changed."));
    }
    const subOrders = [];
    for (const o of s.cart.subOrders) subOrders.push(await subOrderData(tx, s, o.sellerId, promo, input.buyer.id));
    const { totalCents } = s.discounted;
    const order = await tx.marketOrder.create({
      data: {
        buyerId: input.buyer.id,
        subtotalCents: s.cart.subtotalCents,
        shippingCents: s.cart.shippingCents,
        discountCents: s.discounted.discountCents,
        totalCents,
        simulated,
        transferGroup: "mkt_" + randomBytes(16).toString("hex"),
        promoCode: promo?.code ?? null,
        promoAffiliateId: promo?.affiliateId ?? null,
        expiresAt,
        subOrders: { create: subOrders },
        payments: { create: { kind: "FULL", attempt: 1, status: "OPEN", amountCents: totalCents, totalCents, simulated, expiresAt } },
      },
      include: ORDER_INCLUDE,
    });
    await acceptBuyerTerms(tx, { ...input.terms, userId: input.buyer.id, orderId: order.id, ip: input.by.ip, userAgent: input.userAgent }, input.by);
    const short = await reserveVariantStock(tx, s.lines.map((l) => ({ variantId: l.variant.id, quantity: l.quantity })));
    if (short) {
      const title = s.lines.find((l) => l.variant.id === short)?.item.title ?? "An item";
      throw new BuyerError("out_of_stock", title + " just sold out, or there aren't enough left. Check your cart and try again.");
    }
    await marketAuditTx(tx, "market.checkout.created", {
      ...input.by, resource: "MarketOrder", resourceId: order.id,
      metadata: {
        paymentId: order.payments[0].id, totalCents, discountCents: s.discounted.discountCents, promoCode: promo?.code ?? null,
        sellerCount: subOrders.length, lineCount: s.lines.length, expiresAt, simulated,
      },
    });
    // The Stripe lines go in the order the discount was worked out in.
    return { order, payment: order.payments[0], sellable: s };
  }, { timeout: 20_000, maxWait: 5_000 });
}

type CreatedOrder = Awaited<ReturnType<typeof createOrder>>;

/** Our ids go on every line, so SP-M3b can match what was paid. Free shipping has no line. */
export function stripeLines({ order, sellable: s }: CreatedOrder): CheckoutLineInput[] {
  const saved = new Map(order.subOrders.flatMap((o) => o.lines.map((l) => [l.variantId, l] as const)));
  const goods = s.lines.map((l): CheckoutLineInput => {
    const row = saved.get(l.variant.id)!;
    return {
      name: row.titleSnapshot, unitAmountCents: row.unitPriceCents, quantity: row.quantity,
      taxCode: l.variant.listing.taxCode ?? l.variant.listing.category.taxCode,
      metadata: { marketLineId: row.id },
    };
  });
  const shipping = s.discounted.shipping.map((c): CheckoutLineInput => {
    const sub = order.subOrders.find((o) => o.sellerId === c.sellerId)!;
    return {
      name: "Shipping from " + sub.seller.displayName, unitAmountCents: c.cents, quantity: 1, taxCode: SHIPPING_TAX_CODE,
      metadata: { marketShippingFor: sub.id, shippingProfileId: c.profileId },
    };
  });
  return [...goods, ...shipping];
}

/** Undoes a checkout the buyer never got to pay for. If even this fails, the overdue sweep picks it up. */
async function abandon(gateway: StripeGateway, created: CreatedOrder, sessionId: string | null): Promise<void> {
  const { payment, order } = created;
  if (sessionId) {
    await gateway.expireCheckoutSession({ sessionId, idempotencyKey: idempotencyKeyFor("expire", payment.id) })
      .catch((err) => console.error("[market] could not close an unused checkout:", order.id, errorKind(err)));
  }
  await db.$transaction((tx) => closeOpenPayment(tx, { paymentId: payment.id, outcome: "CANCELED", reason: "stripe_failed", by: "system", now: new Date() }))
    .catch((err) => console.error("[market] could not cancel a failed checkout, the sweep will:", order.id, errorKind(err)));
}

export async function startMarketCheckout(input: StartCheckoutInput, deps: StartCheckoutDeps): Promise<{ url: string; orderId: string }> {
  const { gateway } = deps;
  // Fails here, before anything is written, when the rule is missing.
  const { reservationMinutes } = await getMarketRules(["reservationMinutes"]);
  const origin = stripeReturnOrigin();
  // Stock held by abandoned checkouts may be exactly what this buyer needs. A problem here never stops them.
  await releaseExpiredReservations({ loadGateway: async () => gateway, limit: LAZY_RELEASE_LIMIT, now: deps.now })
    .catch((err) => console.error("[market] overdue checkouts weren't cleared:", errorKind(err)));

  const promo = await loadPromo(input.promoCode);
  const now = deps.now ?? new Date();
  const expiresAt = checkoutExpiresAt(now, reservationMinutes);
  const created = await createOrder(input, deps, promo, now, new Date(expiresAt * 1000));
  const { order, payment, sellable } = created;

  let sessionId: string | null = null;
  try {
    const session = await gateway.createCheckoutSession({
      lines: stripeLines(created),
      customerEmail: input.buyer.email,
      successUrl: origin + "/market/checkout/return?order=" + order.id,
      cancelUrl: origin + "/market/cart?checkout=canceled",
      expiresAt,
      transferGroup: order.transferGroup,
      metadata: { marketOrderId: order.id, marketPaymentId: payment.id, userId: input.buyer.id },
      collectShippingAddress: true,
      automaticTax: deps.automaticTax,
      discount: promo && { couponId: promo.couponId, amountCents: sellable.discounted.discountCents },
      idempotencyKey: idempotencyKeyFor("checkout", order.id),
    });
    sessionId = session.id;
    if (!session.url) throw new Error("the checkout has no payment page");
    const { count } = await db.marketPayment.updateMany({ where: { id: payment.id, status: "OPEN" }, data: { stripeCheckoutSessionId: session.id } });
    if (count !== 1) throw new Error("the payment is no longer open");
    return { url: session.url, orderId: order.id };
  } catch (err) {
    console.error("[market] checkout could not be started:", order.id, errorKind(err));
    await abandon(gateway, created, sessionId);
    throw new BuyerError("stripe_failed", "We couldn't open the payment page. You haven't been charged, and your cart is still here. Try again in a minute.", 502);
  }
}
