// Records a paid checkout. The webhook, the buyer's return page, the stock sweep
// and the admin tools all end up here, and it's safe for them to do so at once.
// It never looks at the marketplace switches: a payment in flight always finishes.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { accrueLineCommission } from "./commission";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import { applyStripeAmounts, lineTerms, matchPaidSession, paymentEntries, type SettledSubOrder } from "./finalize-core";
import type { CheckoutLineItemInfo, CheckoutSessionInfo, StripeGateway } from "./gateway/types";
import { postJournal } from "./ledger";
import { consumeVariantStock } from "./listing-stock";
import { flagForReview, holdWholeOrder, lockOrder } from "./order-changes";
import { notifyLatePayment, notifyPaidOrder } from "./order-notify";
import { settleProcessingFee } from "./processing-fee";

export const LATE_PAYMENT_REASON = "The buyer paid after this checkout had ended. Nothing ships and no stock was taken. It needs a refund.";

export type FinalizeState =
  /** This call recorded the payment. */
  | "paid"
  /** This call recorded it, but the order had already ended. */
  | "late"
  | "already_paid"
  /** Stripe says it hasn't been paid. Nothing was changed. */
  | "not_paid";

export interface FinalizeResult {
  state: FinalizeState;
  orderId: string;
  paymentId: string;
}

type Tx = Prisma.TransactionClient;
type PaidSession = CheckoutSessionInfo & { paymentIntentId: string; latestChargeId: string; amountTotalCents: number };

/** Our payment for a session. One whose session id never got saved is found by the id we gave Stripe. */
export async function findSessionPayment(session: Pick<CheckoutSessionInfo, "id" | "metadata">) {
  const include = { order: { select: { buyerId: true, currency: true } } } as const;
  const bySession = await db.marketPayment.findUnique({ where: { stripeCheckoutSessionId: session.id }, include });
  const payment = bySession ?? (session.metadata.marketPaymentId ? await db.marketPayment.findUnique({ where: { id: session.metadata.marketPaymentId }, include }) : null);
  if (!payment) throw new MarketError("payment_unknown", "No marketplace payment matches this checkout.");
  if (payment.stripeCheckoutSessionId !== null && payment.stripeCheckoutSessionId !== session.id) throw new MarketError("payment_mismatch", "This payment belongs to a different checkout.");
  if (session.metadata.marketOrderId !== payment.orderId || session.metadata.userId !== payment.order.buyerId) throw new MarketError("payment_mismatch", "This checkout belongs to a different order or buyer.");
  return payment;
}

/**
 * Always asks Stripe what happened. A caller passes only the session id, never
 * what a webhook or a web address said about it. Throws when Stripe's answer
 * doesn't fit the order, and then nothing has changed.
 */
export async function finalizeMarketPayment(gateway: StripeGateway, sessionId: string, now: Date = new Date()): Promise<FinalizeResult> {
  const session = await gateway.retrieveCheckoutSession(sessionId);
  if (session.id !== sessionId) throw new MarketError("payment_mismatch", "Stripe answered about a different checkout.");
  const payment = await findSessionPayment(session);
  const result = (state: FinalizeState): FinalizeResult => ({ state, orderId: payment.orderId, paymentId: payment.id });
  if (payment.simulated !== (gateway.kind === "simulated")) throw new MarketError("wrong_stripe_mode", "This order was made in a different Stripe mode from the one that's on now.");
  if (payment.status === "PAID") return result("already_paid");
  if (session.paymentStatus !== "paid") return result("not_paid");
  if (session.mode !== "payment" || session.currency !== payment.order.currency) throw new MarketError("payment_mismatch", "This checkout has a different currency or type.");
  if (!session.paymentIntentId || !session.latestChargeId || session.amountTotalCents === null) throw new MarketError("payment_incomplete", "Stripe says this is paid but hasn't given its charge yet.");
  const items = await gateway.listCheckoutLineItems(sessionId); // throws when there's more than one page

  const state = await db.$transaction((tx) => record(tx, payment.id, payment.orderId, session as PaidSession, items, now), { timeout: 30_000, maxWait: 10_000 });
  if (state === "already_paid") return result(state);

  // The sale is saved. Nothing below can undo it, and the fee is asked for again later.
  await settleProcessingFee(gateway, payment.id).catch((err) => console.error("[market] processing fee not settled yet:", payment.orderId, errorKind(err)));
  await (state === "paid" ? notifyPaidOrder(payment.orderId) : notifyLatePayment(payment.orderId)).catch((err) => console.error("[market] order messages failed:", payment.orderId, errorKind(err)));
  return result(state);
}

async function record(tx: Tx, paymentId: string, orderId: string, session: PaidSession, items: CheckoutLineItemInfo[], now: Date): Promise<"paid" | "late" | "already_paid"> {
  await lockOrder(tx, orderId);
  // The sweep closes payments without that lock, so hold the row while deciding.
  const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS "status" FROM "MarketPayment" WHERE "id" = ${paymentId} FOR UPDATE`;
  if (row.status === "PAID") return "already_paid";
  const late = row.status !== "OPEN";
  const order = await tx.marketOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: { subOrders: { include: { lines: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } }, payments: { where: { id: paymentId } } },
  });
  const [payment] = order.payments;
  if (payment.kind !== "FULL") throw new MarketError("payment_kind_unsupported", "Only full payments can be recorded.");
  const paid = matchPaidSession(order.subOrders, session, items);
  const settled = applyStripeAmounts(order.subOrders, paid);

  const flipped = await tx.marketPayment.updateMany({
    where: { id: paymentId, status: late ? { in: ["EXPIRED", "CANCELED"] } : "OPEN" },
    data: {
      status: "PAID", paidAt: now, taxCents: paid.taxCents, totalCents: paid.totalCents,
      stripeCheckoutSessionId: session.id, stripePaymentIntentId: session.paymentIntentId, stripeChargeId: session.latestChargeId,
    },
  });
  if (flipped.count === 0) return "already_paid";

  const orderFlip = await tx.marketOrder.updateMany({
    where: { id: orderId, status: late ? { in: ["EXPIRED", "CANCELED"] } : "PENDING" },
    data: {
      // A late order stays ended. Only one that really sold gets a paid date.
      ...(late ? {} : { status: "PAID", paidAt: now }),
      taxCents: paid.taxCents, discountCents: paid.discountCents, totalCents: paid.totalCents,
      shippingAddress: (session.shipping ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
  if (orderFlip.count !== 1) throw new MarketError("order_not_pending", "The order for this payment isn't waiting to be paid.");
  for (const s of settled) {
    await tx.marketSubOrder.update({
      where: { id: s.id },
      data: { ...(late ? {} : { status: "PAID" }), discountCents: s.discountCents, shippingDiscountCents: s.shippingDiscountCents, taxCents: s.taxCents, sellerNetCents: s.sellerOwedCents },
    });
    for (const l of s.lines) await tx.marketOrderLine.update({ where: { id: l.id }, data: { discountCents: l.discountCents, taxCents: l.taxCents } });
  }

  // Checkout locks the options before the code, so this does too.
  if (!late) {
    const stuck = await consumeVariantStock(tx, order.subOrders.flatMap((s) => s.lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : []))));
    if (stuck) throw new MarketError("stock_mismatch", "The stock held for option " + stuck + " doesn't match this order.");
  }
  await postJournal(
    { journalId: "order:" + orderId + ":pay:" + paymentId, simulated: order.simulated, entries: paymentEntries(orderId, session.latestChargeId, paid.totalCents, settled) },
    { tx },
  );
  if (order.promoCode) await tx.promoCode.updateMany({ where: { code: order.promoCode }, data: { usedCount: { increment: 1 } } });
  if (!late) await accrue(tx, order, settled, now);

  // A cent of rounding per line is expected. More than that means the coupon isn't what we think it is.
  const discountGapCents = paid.discountCents - order.discountCents;
  if (Math.abs(discountGapCents) > items.length) await flagForReview(tx, orderId, "Stripe took off a different discount from the one we showed the buyer. Check the promo code's coupon.");
  if (late) {
    await flagForReview(tx, orderId, LATE_PAYMENT_REASON);
    await holdWholeOrder(tx, { orderId, reason: "SELLER_REVIEW", note: LATE_PAYMENT_REASON, by: "system", now });
  }
  await marketAuditTx(tx, late ? "market.order.paid_late" : "market.order.paid", {
    actor: "system", resource: "MarketOrder", resourceId: orderId,
    metadata: { paymentId, chargeId: session.latestChargeId, totalCents: paid.totalCents, taxCents: paid.taxCents, discountCents: paid.discountCents, discountGapCents, sellerCount: settled.length, simulated: order.simulated },
  });
  return late ? "late" : "paid";
}

/** Once per line, and only here: accrueLineCommission() isn't a full replay guard by itself. */
async function accrue(tx: Tx, order: { id: string; buyerId: string; simulated: boolean; promoCode: string | null; promoAffiliateId: string | null }, subOrders: SettledSubOrder[], now: Date): Promise<void> {
  if (!order.promoCode || !order.promoAffiliateId) return;
  for (const s of subOrders) {
    let commissionCents = 0;
    for (const l of s.lines) {
      const r = await accrueLineCommission(tx, {
        orderId: order.id, subOrderId: s.id, lineId: l.id, sellerId: s.sellerId, affiliateId: order.promoAffiliateId, promoCode: order.promoCode,
        buyerUserId: order.buyerId, listCents: l.grossCents, feeCents: l.platformFeeCents, commissionCapBps: lineTerms(l).commissionCapBps, simulated: order.simulated,
      }, now);
      const cents = "commissionCents" in r ? r.commissionCents : 0;
      await tx.marketOrderLine.update({ where: { id: l.id }, data: { commissionCents: cents, commissionBlockedReason: r.status === "blocked" ? r.reason : null } });
      commissionCents += cents;
    }
    await tx.marketSubOrder.update({ where: { id: s.id }, data: { commissionCents } });
  }
}
