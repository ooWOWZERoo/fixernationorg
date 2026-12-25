// Records a paid checkout. The webhook, the buyer's return page, the stock sweep
// and the admin tools all end up here, and it's safe for them to do so at once.
// It never looks at the marketplace switches: a payment in flight always finishes.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { paidPart } from "./booking-core";
import { notifyBooking } from "./booking-notify";
import { startPayoutWait } from "./booking-release";
import { confirmBooking } from "./bookings";
import { accrueCommissionTopUp, accrueLineCommission } from "./commission";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import { applyStripeAmounts, lineTerms, matchPaidSession, paymentEntries, type SettledSubOrder } from "./finalize-core";
import type { CheckoutLineItemInfo, CheckoutSessionInfo, StripeGateway } from "./gateway/types";
import { postJournal } from "./ledger";
import { consumeVariantStock } from "./listing-stock";
import { holdWholeOrder } from "./holds";
import { flagForReview, lockOrder } from "./order-changes";
import { alertAdmins, notifyLatePayment, notifyPaidOrder, sendPendingMarketNotifications } from "./order-notify";
import { LATE_BALANCE_REF, isRefundOnly } from "./order-text";
import { needsReview, reviewNotCharged, reviewUnrecordedPayment } from "./payment-review";
import { settleProcessingFee } from "./processing-fee";

export const LATE_PAYMENT_REASON = "The buyer paid after this checkout had ended. Nothing ships and no stock was taken. It needs a refund.";

export const LATE_BOOKING_REASON = "The buyer paid the deposit after this checkout had ended. The time was already given back, so nothing is booked. It needs a refund.";

export const LATE_BALANCE_REASON = "The buyer paid the balance of this booking after it had been closed. Decide whether the seller gets it, or refund it.";

export const LATE_BALANCE_REFUND_REASON = "The buyer paid the balance of this booking after it had been refunded. The seller can't be paid for it, so refund the balance.";

const DISCOUNT_GAP_REASON = "Stripe took off a different discount from the one we showed the buyer. Check the promo code's coupon.";

export type FinalizeState =
  /** This call recorded the payment. */
  | "paid"
  /** This call recorded it, but the order had already ended. */
  | "late"
  | "already_paid"
  /** Stripe says it hasn't been paid. Nothing was changed. */
  | "not_paid"
  /** Stripe finished the checkout for free, which we never allow. The order is canceled, and admins are told. */
  | "not_charged";

export interface FinalizeResult {
  state: FinalizeState;
  orderId: string;
  paymentId: string;
}

type Tx = Prisma.TransactionClient;
type PaidSession = CheckoutSessionInfo & { paymentIntentId: string; latestChargeId: string; amountTotalCents: number };

type SessionRef = Pick<CheckoutSessionInfo, "id" | "metadata">;

/** One whose session id never got saved is found by the id we gave Stripe. */
async function lookUpPayment(session: SessionRef) {
  const include = { order: { select: { buyerId: true, currency: true } } } as const;
  const bySession = await db.marketPayment.findUnique({ where: { stripeCheckoutSessionId: session.id }, include });
  const payment = bySession ?? (session.metadata.marketPaymentId ? await db.marketPayment.findUnique({ where: { id: session.metadata.marketPaymentId }, include }) : null);
  if (!payment) throw new MarketError("payment_unknown", "No marketplace payment matches this checkout.");
  return payment;
}

function checkBelongs(payment: Awaited<ReturnType<typeof lookUpPayment>>, session: SessionRef): void {
  if (payment.stripeCheckoutSessionId !== null && payment.stripeCheckoutSessionId !== session.id) throw new MarketError("payment_mismatch", "This payment belongs to a different checkout.");
  if (session.metadata.marketOrderId !== payment.orderId || session.metadata.userId !== payment.order.buyerId) throw new MarketError("payment_mismatch", "This checkout belongs to a different order or buyer.");
}

/** Our payment for a session. */
export async function findSessionPayment(session: SessionRef) {
  const payment = await lookUpPayment(session);
  checkBelongs(payment, session);
  return payment;
}

/**
 * Always asks Stripe what happened. A caller passes only the session id, never
 * what a webhook or a web address said about it. Throws when Stripe's answer
 * doesn't fit the order. Then nothing is recorded as paid, but if money was taken
 * the order is put on hold and admins are told, once.
 */
export async function finalizeMarketPayment(gateway: StripeGateway, sessionId: string, now: Date = new Date()): Promise<FinalizeResult> {
  const session = await gateway.retrieveCheckoutSession(sessionId);
  if (session.id !== sessionId) throw new MarketError("payment_mismatch", "Stripe answered about a different checkout.");
  const payment = await lookUpPayment(session);
  const result = (state: FinalizeState): FinalizeResult => ({ state, orderId: payment.orderId, paymentId: payment.id });
  if (payment.simulated !== (gateway.kind === "simulated")) throw new MarketError("wrong_stripe_mode", "This order was made in a different Stripe mode from the one that's on now.");
  try {
    checkBelongs(payment, session);
    if (payment.status === "PAID") {
      // An earlier run may have died before its emails went out.
      await sendEmails(payment.orderId);
      return result("already_paid");
    }
    if (session.status === "complete" && session.paymentStatus === "no_payment_required") {
      await reviewNotCharged({ paymentId: payment.id, orderId: payment.orderId, session, now });
      return result("not_charged");
    }
    if (session.paymentStatus !== "paid") return result("not_paid");
    return result(await recordPaid(gateway, payment, session, now));
  } catch (err) {
    if (session.paymentStatus === "paid" && needsReview(err)) {
      // In its own transaction: the one that refused has already been undone.
      await reviewUnrecordedPayment({ paymentId: payment.id, orderId: payment.orderId, session, error: err, now })
        .catch((e) => console.error("[market] a payment that doesn't match wasn't flagged:", payment.orderId, errorKind(e)));
    }
    throw err;
  }
}

const sendEmails = (orderId: string) =>
  sendPendingMarketNotifications({ orderId }).catch((err) => console.error("[market] order emails not sent yet:", orderId, errorKind(err)));

async function recordPaid(gateway: StripeGateway, payment: Awaited<ReturnType<typeof lookUpPayment>>, session: CheckoutSessionInfo, now: Date): Promise<"paid" | "late" | "already_paid"> {
  if (session.mode !== "payment" || session.currency !== payment.order.currency) throw new MarketError("payment_mismatch", "This checkout has a different currency or type.");
  if (!session.paymentIntentId || !session.latestChargeId || session.amountTotalCents === null) throw new MarketError("payment_incomplete", "Stripe says this is paid but hasn't given its charge yet.");
  const items = await gateway.listCheckoutLineItems(session.id); // throws when there's more than one page

  const state = await db.$transaction((tx) => record(tx, payment.id, payment.orderId, session as PaidSession, items, now), { timeout: 30_000, maxWait: 10_000 });
  // The sale is saved, and so are its messages. Nothing below can undo it, and the fee is asked for again later.
  if (state !== "already_paid") {
    await settleProcessingFee(gateway, payment.id).catch((err) => console.error("[market] processing fee not settled yet:", payment.orderId, errorKind(err)));
  }
  await sendEmails(payment.orderId);
  return state;
}

async function record(tx: Tx, paymentId: string, orderId: string, session: PaidSession, items: CheckoutLineItemInfo[], now: Date): Promise<"paid" | "late" | "already_paid"> {
  await lockOrder(tx, orderId);
  // The sweep closes payments without that lock, so hold the row while deciding.
  const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS "status" FROM "MarketPayment" WHERE "id" = ${paymentId} FOR UPDATE`;
  if (row.status === "PAID") return "already_paid";
  const order = await tx.marketOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: { subOrders: { include: { lines: { orderBy: { id: "asc" }, include: { booking: { select: { id: true, status: true, depositCents: true, balanceCents: true } } } } }, orderBy: { id: "asc" } }, payments: true },
  });
  const payment = order.payments.find((p) => p.id === paymentId)!;
  const bookings = order.subOrders.flatMap((s) => s.lines.flatMap((l) => (l.booking ? [l.booking] : [])));
  const [booked] = bookings;
  const isBooking = bookings.length === 1 && order.subOrders.length === 1;
  const isDeposit = isBooking && payment.kind === "DEPOSIT" && booked.depositCents === payment.amountCents;
  const already = (kind: string) => order.payments.some((p) => p.kind === kind && p.status === "PAID");
  const isBalance = isBooking && payment.kind === "BALANCE" && booked.balanceCents === payment.amountCents && already("DEPOSIT");
  if (isBalance && already("BALANCE")) throw new MarketError("payment_mismatch", "The balance of this booking was already paid once.");
  // A booking never goes through as a full payment, or the other way round.
  if (!isDeposit && !isBalance && (payment.kind !== "FULL" || bookings.length > 0)) throw new MarketError("payment_kind_unsupported", "This kind of payment can't be recorded for this order.");
  // A balance is on time for as long as the booking waits for it, whichever of its payment pages was used.
  const late = isBalance ? booked.status !== "AWAITING_BALANCE" : row.status !== "OPEN";
  // Each payment of a booking is matched, earned and owed as the part of the price it covers. The saved lines keep the full price.
  const parts = isDeposit || isBalance ? order.subOrders.map((s) => paidPart(s, isBalance ? booked.depositCents : 0, payment.amountCents)) : order.subOrders;
  const paid = matchPaidSession(parts, session, items);
  const settled = applyStripeAmounts(parts, paid);

  const flipped = await tx.marketPayment.updateMany({
    where: { id: paymentId, status: isBalance ? { in: ["OPEN", "EXPIRED", "CANCELED"] } : late ? { in: ["EXPIRED", "CANCELED"] } : "OPEN" },
    data: {
      status: "PAID", paidAt: now, taxCents: paid.taxCents, totalCents: paid.totalCents,
      stripeCheckoutSessionId: session.id, stripePaymentIntentId: session.paymentIntentId, stripeChargeId: session.latestChargeId,
    },
  });
  if (flipped.count === 0) return "already_paid";

  // The order is already paid when a balance comes in, so its amounts go on top.
  const orderFlip = isBalance
    ? await tx.marketOrder.updateMany({
      where: { id: orderId, status: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] } },
      data: { ...(order.status === "REFUNDED" ? { status: "PARTIALLY_REFUNDED" } : {}), taxCents: { increment: paid.taxCents }, totalCents: { increment: paid.totalCents } },
    })
    : await tx.marketOrder.updateMany({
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
    if (isBalance) {
      await tx.marketSubOrder.update({ where: { id: s.id }, data: { taxCents: { increment: s.taxCents }, sellerNetCents: { increment: s.sellerOwedCents } } });
      for (const l of s.lines) await tx.marketOrderLine.update({ where: { id: l.id }, data: { taxCents: { increment: l.taxCents } } });
      continue;
    }
    await tx.marketSubOrder.update({
      where: { id: s.id },
      data: { ...(late ? {} : { status: "PAID" }), discountCents: s.discountCents, shippingDiscountCents: s.shippingDiscountCents, taxCents: s.taxCents, sellerNetCents: s.sellerOwedCents },
    });
    for (const l of s.lines) await tx.marketOrderLine.update({ where: { id: l.id }, data: { discountCents: l.discountCents, taxCents: l.taxCents } });
  }

  // Checkout locks the options before the code, so this does too.
  if (!late && isBalance) {
    await tx.booking.update({ where: { id: booked.id }, data: { status: "COMPLETED" } });
    await marketAuditTx(tx, "market.booking.balance_paid", { actor: "system", resource: "Booking", resourceId: booked.id, metadata: { orderId, paymentId, balanceCents: booked.balanceCents, totalCents: paid.totalCents } });
    await startPayoutWait(tx, { bookingId: booked.id, subOrderId: order.subOrders[0].id, from: now, why: "balance_paid", by: "system" });
  } else if (!late) {
    for (const b of bookings) await confirmBooking(tx, { bookingId: b.id, paymentId, by: "system" });
    const stuck = await consumeVariantStock(tx, order.subOrders.flatMap((s) => s.lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : []))));
    if (stuck) throw new MarketError("stock_mismatch", "The stock held for option " + stuck + " doesn't match this order.");
  }
  await postJournal(
    { journalId: "order:" + orderId + ":pay:" + paymentId, simulated: order.simulated, entries: paymentEntries(orderId, session.latestChargeId, paid.totalCents, settled) },
    { tx },
  );
  if (order.promoCode && !isBalance) await tx.promoCode.updateMany({ where: { code: order.promoCode }, data: { usedCount: { increment: 1 } } });
  if (!late) await accrue(tx, order, settled, now, isBalance);

  // A cent of rounding per line is expected. More than that means the coupon isn't what we think it is.
  const discountGapCents = paid.discountCents - (isBalance ? 0 : order.discountCents);
  if (Math.abs(discountGapCents) > items.length) {
    await flagForReview(tx, orderId, DISCOUNT_GAP_REASON);
    await holdWholeOrder(tx, { orderId, reason: "SELLER_REVIEW", refId: "discount-gap", note: DISCOUNT_GAP_REASON, by: "system", now });
    await alertAdmins(tx, orderId, "A marketplace discount doesn't match", "Stripe took off a different discount from the one the buyer saw. Payouts for this order are on hold until someone checks it.");
  }
  if (late) {
    const refundOnly = isBalance && isRefundOnly(order.subOrders[0].status, LATE_BALANCE_REF);
    const reason = refundOnly ? LATE_BALANCE_REFUND_REASON : isBalance ? LATE_BALANCE_REASON : isDeposit ? LATE_BOOKING_REASON : LATE_PAYMENT_REASON;
    await flagForReview(tx, orderId, reason);
    await holdWholeOrder(tx, { orderId, reason: "SELLER_REVIEW", refId: isBalance ? LATE_BALANCE_REF : "paid-late", note: reason, by: "system", now });
    for (const b of bookings) await marketAuditTx(tx, "market.booking.paid_late", { actor: "system", resource: "Booking", resourceId: b.id, metadata: { orderId, paymentId, kind: payment.kind, amountCents: payment.amountCents } });
    await notifyLatePayment(tx, { ...order, what: refundOnly ? "refunded_balance" : isBalance ? "balance" : isDeposit ? "booking" : "order" });
  } else if (isBalance) {
    await notifyBooking(tx, booked.id, "BALANCE_PAID");
  } else {
    await notifyPaidOrder(tx, orderId, paymentId);
  }
  await marketAuditTx(tx, late ? "market.order.paid_late" : "market.order.paid", {
    actor: "system", resource: "MarketOrder", resourceId: orderId,
    metadata: { paymentId, kind: payment.kind, chargeId: session.latestChargeId, totalCents: paid.totalCents, taxCents: paid.taxCents, discountCents: paid.discountCents, discountGapCents, sellerCount: settled.length, simulated: order.simulated },
  });
  return late ? "late" : "paid";
}

interface AccrualOrder {
  id: string;
  buyerId: string;
  simulated: boolean;
  promoCode: string | null;
  promoAffiliateId: string | null;
  /** As saved, with full prices. */
  subOrders: { lines: { id: string; grossCents: number; platformFeeCents: number }[] }[];
}

/** Once per line and payment, and only here: accrueLineCommission() isn't a full replay guard by itself. A balance adds to what the deposit earned. */
async function accrue(tx: Tx, order: AccrualOrder, subOrders: SettledSubOrder[], now: Date, isBalance: boolean): Promise<void> {
  if (!order.promoCode || !order.promoAffiliateId) return;
  const saved = new Map(order.subOrders.flatMap((s) => s.lines.map((l) => [l.id, l] as const)));
  for (const s of subOrders) {
    let commissionCents = 0;
    for (const l of s.lines) {
      const full = saved.get(l.id)!;
      const input = {
        orderId: order.id, subOrderId: s.id, lineId: l.id, sellerId: s.sellerId, affiliateId: order.promoAffiliateId, promoCode: order.promoCode,
        buyerUserId: order.buyerId, listCents: full.grossCents, feeCents: full.platformFeeCents, commissionCapBps: lineTerms(l).commissionCapBps, simulated: order.simulated,
      };
      if (isBalance) {
        await accrueCommissionTopUp(tx, input, now);
        continue;
      }
      const r = await accrueLineCommission(tx, { ...input, collectedCents: l.grossCents }, now);
      const cents = "commissionCents" in r ? r.commissionCents : 0;
      await tx.marketOrderLine.update({ where: { id: l.id }, data: { commissionCents: cents, commissionBlockedReason: r.status === "blocked" ? r.reason : null } });
      commissionCents += cents;
    }
    if (!isBalance) await tx.marketSubOrder.update({ where: { id: s.id }, data: { commissionCents } });
  }
}
