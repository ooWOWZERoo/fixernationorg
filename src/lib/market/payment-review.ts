// Finished checkouts we can't record as a sale. Each one leaves a note, holds the
// payouts and tells the admins, once, however often Stripe's answer comes back.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { closeOpenPayment } from "./close-payment";
import type { MarketError } from "./errors";
import type { CheckoutSessionInfo } from "./gateway/types";
import { holdWholeOrder } from "./holds";
import { flagForReview, lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { UNRECORDED_PAYMENT } from "./order-text";

/** Refusals that asking Stripe again won't fix by itself. A missing charge or a Stripe outage usually does. */
const REVIEW_CODES = new Set(["payment_mismatch", "stock_mismatch", "checkout_lines_incomplete", "order_not_pending", "terms_unreadable", "payment_kind_unsupported", "booking_not_held"]);

export const needsReview = (err: unknown): err is MarketError => err instanceof Error && REVIEW_CODES.has((err as Partial<MarketError>).code ?? "");

const NOT_CHARGED_REASON = "Stripe finished this checkout without charging anything. The order is canceled and its stock is back on sale. Check the promo code's coupon.";

interface Case {
  paymentId: string;
  orderId: string;
  session: CheckoutSessionInfo;
  now: Date;
}

async function flagAndHold(tx: Prisma.TransactionClient, c: Case, a: { reason: string; action: string; code: string; title: string; body: string }): Promise<void> {
  if (!(await flagForReview(tx, c.orderId, a.reason))) return;
  const held = await holdWholeOrder(tx, { orderId: c.orderId, reason: "SELLER_REVIEW", refId: a.code, note: a.reason, by: "system", now: c.now });
  await marketAuditTx(tx, a.action, {
    actor: "system", resource: "MarketOrder", resourceId: c.orderId,
    metadata: { paymentId: c.paymentId, sessionId: c.session.id, chargeId: c.session.latestChargeId, amountCents: c.session.amountTotalCents, code: a.code, held },
  });
  await alertAdmins(tx, c.orderId, a.title, a.body);
}

/** The buyer was charged, but the payment doesn't fit the order. The order and its stock stay as they are. */
export async function reviewUnrecordedPayment(c: Case & { error: MarketError }): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, c.orderId);
    const payment = await tx.marketPayment.findUniqueOrThrow({ where: { id: c.paymentId }, include: { order: { select: { reviewReason: true } } } });
    const sameSession = payment.stripeCheckoutSessionId === null || payment.stripeCheckoutSessionId === c.session.id;
    // Somebody else recorded this very payment in the meantime.
    if (payment.status === "PAID" && sameSession) return;
    // With the charge saved, a later refund or dispute is traced to this order without asking Stripe.
    if (sameSession && payment.stripeChargeId === null && c.session.latestChargeId) {
      await tx.marketPayment.update({ where: { id: c.paymentId }, data: { stripeChargeId: c.session.latestChargeId, stripePaymentIntentId: c.session.paymentIntentId } });
    }
    // A later try can fail for another reason. One note is enough.
    if (payment.order.reviewReason?.includes(UNRECORDED_PAYMENT)) return;
    await flagAndHold(tx, c, {
      reason: UNRECORDED_PAYMENT + " " + c.error.message, action: "market.order.payment_unrecorded", code: c.error.code,
      title: "A marketplace payment doesn't match its order", body: "The buyer was charged, but the order isn't marked as paid. Payouts are on hold. Compare the order with the payment in Stripe.",
    });
  });
}

/** Checkout refuses free orders, so this means something is wrong. Nobody paid, so the stock doesn't have to wait for an admin. */
export async function reviewNotCharged(c: Case): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockOrder(tx, c.orderId);
    await flagAndHold(tx, c, {
      reason: NOT_CHARGED_REASON, action: "market.order.not_charged", code: "no_payment_required",
      title: "A marketplace checkout finished for free", body: "Stripe didn't charge the buyer anything, so we canceled the order. Check the promo code's coupon.",
    });
  });
  // Apart from the note, so a problem with the stock can't undo it.
  await db.$transaction((tx) => closeOpenPayment(tx, { paymentId: c.paymentId, outcome: "CANCELED", reason: "nothing_charged", by: "system", now: c.now }));
}
