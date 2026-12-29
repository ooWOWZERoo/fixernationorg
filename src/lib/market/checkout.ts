// Starts a marketplace checkout: the order is saved and its stock held first, and only
// then is Stripe asked for a payment page.
import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { PROMO_CODE_INVALID_MESSAGE } from "@/lib/promo-codes";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { taxCodeFor } from "./checkout-core";
import { closeOpenPayment } from "./close-payment";
import { loadCommissionContext } from "./commission";
import { evaluateCommission } from "./commission-guard";
import { errorKind } from "./connect-errors";
import { acceptBuyerTerms } from "./documents";
import { BuyerError } from "./errors";
import { checkoutExpiresAt } from "./gateway/checkout";
import { idempotencyKeyFor } from "./gateway/guards";
import type { CheckoutLineInput, CreateCheckoutSessionInput, StripeGateway } from "./gateway/types";
import { reserveVariantStock } from "./listing-stock";
import { buyerOrderPath } from "./order-text";
import { sellerOwedCents } from "./pricing";
import { loadPromo, quoteMarketCart, returnsHash, sellerPaysForDiscount, shippingDiscountFor, type Promo, type SellableCart } from "./quote";
import { cartSellerIds, requireRehearsal } from "./rehearsal";
import { closeBuyerCheckouts, releaseExpiredReservations } from "./reservations";
import { stripeReturnOrigin } from "./return-origin";
import { getMarketRules } from "./rules";

/** Stripe's tax code for shipping. */
const SHIPPING_TAX_CODE = "txcd_92010001";
/** How many overdue checkouts a buyer waits for us to clear before their own starts. */
const LAZY_RELEASE_LIMIT = 5;
/** Starting a checkout closes the buyer's earlier ones. This is for when Stripe won't let us. */
const MAX_OPEN_CHECKOUTS = 3;

export interface StartCheckoutInput {
  items: unknown;
  promoCode: string | null;
  /** The total the buyer was looking at. Only compared with ours, never charged. */
  expectedTotalCents: number;
  /** The return terms on the page the buyer was looking at (publicQuote). A page from before they were shown sends none. */
  expectedReturnsHash?: string | null;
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

/** Checkouts by one buyer take turns, so the count can't be raced. */
export async function checkOpenCheckouts(tx: Prisma.TransactionClient, buyerId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-buyer:" + buyerId}))`;
  const open = await tx.marketPayment.count({ where: { status: "OPEN", kind: { not: "BALANCE" }, order: { buyerId } } });
  if (open >= MAX_OPEN_CHECKOUTS) {
    throw new BuyerError("too_many_checkouts", "You already have " + open + " unpaid checkouts open, and we couldn't close them. Finish paying for one, or wait about half an hour and try again.");
  }
}

/**
 * An unpaid checkout holds one use of its code until it's paid or closed. The
 * row lock makes checkouts with the same code take turns. Run it after the
 * stock is reserved and before the order is saved: SP-M3b locks in that order too.
 */
async function checkPromoUses(tx: Prisma.TransactionClient, code: string, now: Date): Promise<void> {
  const [row] = await tx.$queryRaw<{ maxUses: number | null; usedCount: number }[]>`SELECT "maxUses", "usedCount" FROM "PromoCode" WHERE "code" = ${code} FOR NO KEY UPDATE`;
  if (!row) throw new BuyerError("promo_invalid", PROMO_CODE_INVALID_MESSAGE, 400);
  if (row.maxUses === null) return;
  const held = await tx.marketPayment.count({ where: { status: "OPEN", expiresAt: { gt: now }, order: { promoCode: code } } });
  if (row.usedCount + held >= row.maxUses) throw new BuyerError("promo_used_up", "That code has been used up. Remove it to go on.");
}

/** Everything the order needs, saved together or not at all. */
async function createOrder(input: StartCheckoutInput, deps: StartCheckoutDeps, promo: Promo | null, now: Date, expiresAt: Date, rehearsal: boolean) {
  const simulated = deps.gateway.kind === "simulated";
  return db.$transaction(async (tx) => {
    await checkOpenCheckouts(tx, input.buyer.id);
    const quote = await quoteMarketCart(input.items, { buyerId: input.buyer.id, simulated, promo, now, client: tx });
    if (quote.promoProblem) throw new BuyerError("promo_unusable", quote.promoProblem);
    const s = quote.sellable;
    if (!s) {
      const first = quote.lines.find((l) => l.problem);
      throw new BuyerError("cart_changed", quote.problem ?? (first?.item && first.problem?.code !== "UNAVAILABLE" ? first.item.title + ": " : "") + (first?.problem?.message ?? "Your cart changed."));
    }
    const { totalCents } = s.discounted;
    if (totalCents !== input.expectedTotalCents) {
      throw new BuyerError("price_changed", "Prices changed since you opened this page. Review your cart and the new total, then try again.");
    }
    if (input.expectedReturnsHash && returnsHash(s) !== input.expectedReturnsHash) {
      throw new BuyerError("returns_changed", "A seller changed their return terms since you opened this page. Read the new ones under the item, then try again.");
    }
    // Reserved before the order lines exist, because saving a line also locks its option.
    const short = await reserveVariantStock(tx, s.lines.map((l) => ({ variantId: l.variant.id, quantity: l.quantity })));
    if (short) {
      const title = s.lines.find((l) => l.variant.id === short)?.item.title ?? "An item";
      throw new BuyerError("out_of_stock", title + " just sold out, or there aren't enough left. Check your cart and try again.");
    }
    if (promo) await checkPromoUses(tx, promo.code, now);
    const subOrders = [];
    for (const o of s.cart.subOrders) subOrders.push(await subOrderData(tx, s, o.sellerId, promo, input.buyer.id));
    const order = await tx.marketOrder.create({
      data: {
        buyerId: input.buyer.id,
        subtotalCents: s.cart.subtotalCents,
        shippingCents: s.cart.shippingCents,
        discountCents: s.discounted.discountCents,
        totalCents,
        // With automatic tax on, Stripe won't take a payment it hasn't worked the tax out for.
        taxCalculated: deps.automaticTax,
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
    await marketAuditTx(tx, "market.checkout.created", {
      ...input.by, resource: "MarketOrder", resourceId: order.id,
      metadata: {
        paymentId: order.payments[0].id, totalCents, discountCents: s.discounted.discountCents, promoCode: promo?.code ?? null,
        sellerCount: subOrders.length, lineCount: s.lines.length, expiresAt, simulated, ...(rehearsal ? { rehearsal } : {}),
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
      taxCode: taxCodeFor(l.variant.listing),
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

interface UnpaidOrder {
  order: { id: string; transferGroup: string };
  payment: { id: string };
}

/**
 * Undoes a checkout the buyer never got to pay for. If Stripe won't close the
 * session, the order keeps its stock or its booked time and the session id, and a later sweep closes both.
 */
async function abandon(gateway: StripeGateway, created: UnpaidOrder, sessionId: string | null): Promise<void> {
  const { payment, order } = created;
  if (sessionId) {
    try {
      await gateway.expireCheckoutSession({ sessionId, idempotencyKey: idempotencyKeyFor("expire", payment.id) });
    } catch (err) {
      console.error("[market] could not close an unused checkout, what it holds stays held:", order.id, errorKind(err));
      await db.marketPayment.updateMany({ where: { id: payment.id, status: "OPEN" }, data: { stripeCheckoutSessionId: sessionId } })
        .catch((e) => console.error("[market] could not save the session of an unused checkout:", order.id, errorKind(e)));
      return;
    }
  }
  await db.$transaction((tx) => closeOpenPayment(tx, { paymentId: payment.id, outcome: "CANCELED", reason: "stripe_failed", by: "system", now: new Date() }))
    .catch((err) => console.error("[market] could not cancel a failed checkout, the sweep will:", order.id, errorKind(err)));
}

export type PaymentPageInput = Pick<CreateCheckoutSessionInput, "lines" | "customerEmail" | "successUrl" | "cancelUrl" | "expiresAt" | "collectShippingAddress" | "automaticTax" | "discount"> & { userId: string; failed: string; /** Left out, there can only be one page for the order. */ idempotencyKey?: string };

/** Asks Stripe for the payment page of an order that is already saved. If that fails, the order is undone (for a balance, only the payment) and the buyer is told. */
export async function openPaymentPage(gateway: StripeGateway, created: UnpaidOrder, input: PaymentPageInput): Promise<string> {
  const { order, payment } = created;
  const { userId, failed, idempotencyKey = idempotencyKeyFor("checkout", order.id), ...page } = input;
  let sessionId: string | null = null;
  try {
    const session = await gateway.createCheckoutSession({
      ...page,
      transferGroup: order.transferGroup,
      metadata: { marketOrderId: order.id, marketPaymentId: payment.id, userId },
      idempotencyKey,
    });
    sessionId = session.id;
    if (!session.url) throw new Error("the checkout has no payment page");
    const { count } = await db.marketPayment.updateMany({ where: { id: payment.id, status: "OPEN" }, data: { stripeCheckoutSessionId: session.id } });
    if (count !== 1) throw new Error("the payment is no longer open");
    return session.url;
  } catch (err) {
    console.error("[market] checkout could not be started:", order.id, errorKind(err));
    await abandon(gateway, created, sessionId);
    throw new BuyerError("stripe_failed", failed, 502);
  }
}

/** One checkout at a time, so nobody pays twice or is told that what they hold themselves is gone. */
export async function closeEarlierCheckouts(gateway: StripeGateway, input: { buyer: { id: string }; by: AuditBy }, now: Date | undefined): Promise<void> {
  const earlier = await closeBuyerCheckouts(input.buyer.id, { loadGateway: async () => gateway, by: input.by, now });
  if (earlier.paid > 0 || earlier.left.some((l) => l.reason === "paid_not_finished")) {
    throw new BuyerError("earlier_order_paid", "You already paid for an earlier order, and we're still finishing it. Give it a few minutes before you order again.");
  }
}

export async function startMarketCheckout(input: StartCheckoutInput, deps: StartCheckoutDeps): Promise<{ url: string; orderId: string }> {
  const { gateway } = deps;
  const rehearsal = await requireRehearsal({ buyerId: input.buyer.id, ip: input.by.ip, sellerIds: () => cartSellerIds(input.items) });
  // Fails here, before anything is written, when the rule is missing.
  const { reservationMinutes } = await getMarketRules(["reservationMinutes"]);
  const origin = stripeReturnOrigin();
  const promo = await loadPromo(input.promoCode);
  await closeEarlierCheckouts(gateway, input, deps.now);
  // Stock held by abandoned checkouts may be exactly what this buyer needs. A problem here never stops them.
  await releaseExpiredReservations({ loadGateway: async () => gateway, limit: LAZY_RELEASE_LIMIT, now: deps.now })
    .catch((err) => console.error("[market] overdue checkouts weren't cleared:", errorKind(err)));

  const now = deps.now ?? new Date();
  const expiresAt = checkoutExpiresAt(now, reservationMinutes);
  const created = await createOrder(input, deps, promo, now, new Date(expiresAt * 1000), rehearsal);
  const { order, sellable } = created;
  const url = await openPaymentPage(gateway, created, {
    lines: stripeLines(created),
    customerEmail: input.buyer.email,
    successUrl: origin + buyerOrderPath(order.id) + "?checkout=success",
    cancelUrl: origin + "/market/cart?checkout=canceled",
    expiresAt,
    collectShippingAddress: true,
    automaticTax: deps.automaticTax,
    discount: promo && { couponId: promo.couponId, amountCents: sellable.discounted.discountCents },
    userId: input.buyer.id,
    failed: "We couldn't open the payment page. You haven't been charged, and your cart is still here. Try again in a minute.",
  });
  return { url, orderId: order.id };
}
