// Messages about an order. Notifications on the site are written in the caller's
// transaction. Emails are saved there too, as rows to send, and go out after it, so
// a crash can't lose either. The delivery address is never in any of them.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildBookingPaidEmail, buildNewBookingEmail } from "@/lib/emails/market-booking";
import { buildNewOrderEmail, buildOrderCanceledEmail, buildOrderPaidEmail, buildOrderShippedEmail, buildRefundEmail } from "@/lib/emails/market-order";
import { buildCaseEmail } from "@/lib/emails/market-case";
import { siteOrigin } from "@/lib/site-origin";
import { NOT_NEEDED, bookingNoticeEmail } from "./booking-notify";
import { agreedCancelHours } from "./booking-lifecycle-core";
import { SELLER_BOOKINGS_PATH, bookingPath, bookingWhen, cancelText } from "./booking-text";
import { buyerCasePath, noticeText, sellerCasePath, type CaseNoticeStep } from "./case-text";
import { sellerChargebackNotice, sellerChargebackPath, type ChargebackStep } from "./chargeback-text";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import { reviewRequestEmail } from "./review-notify";
import { adminOrderPath, buyerOrderPath, sellerOrderPath } from "./order-text";
import { formatCents } from "./terms-form";

type Tx = Prisma.TransactionClient;

const sellerPath = (sellerId: string) => "/account/seller?sellerId=" + encodeURIComponent(sellerId);
const sellerBookingsPath = (sellerId: string) => SELLER_BOOKINGS_PATH + "?sellerId=" + encodeURIComponent(sellerId);
/** Never the address: it would end up in a notification or an email. */
const BOOKING = { select: { id: true, startAt: true, endAt: true, timezone: true, cancelFreeHours: true, depositCents: true, balanceCents: true } } as const;

/** Shows up in every admin's notifications. */
export async function notifyAdmins(tx: Tx, notice: { type: string; title: string; body: string; link: string }): Promise<void> {
  const admins = await tx.user.findMany({ where: { adminRole: { in: ["ADMIN", "SUPER_ADMIN"] } }, select: { id: true } });
  await tx.notification.createMany({ data: admins.map((a) => ({ userId: a.id, ...notice })) });
}

/** The same, with a link to the order. */
export const alertAdmins = (tx: Tx, orderId: string, title: string, body: string): Promise<void> =>
  notifyAdmins(tx, { type: "MARKET_ORDER_REVIEW", title, body, link: adminOrderPath(orderId) });

/** When the buyer can cancel for free, worded from the terms saved with their order. */
const cancelLine = (line: { termsSnapshot: unknown }, booking: { startAt: Date; timezone: string; cancelFreeHours: number }): string =>
  cancelText({ startAt: booking.startAt, timezone: booking.timezone, cancelFreeHours: agreedCancelHours(line.termsSnapshot, booking.cancelFreeHours) }, new Date());

/** For the buyer and every seller. Call it once, where the payment is recorded. */
export async function notifyPaidOrder(tx: Tx, orderId: string, paymentId: string): Promise<void> {
  const { buyerId, subOrders } = await tx.marketOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: { buyerId: true, subOrders: { orderBy: { id: "asc" }, select: { id: true, sellerId: true, seller: { select: { displayName: true, ownerUserId: true } }, lines: { select: { titleSnapshot: true, termsSnapshot: true, booking: BOOKING } } } } },
  });
  const [line] = subOrders[0].lines;
  await tx.notification.createMany({
    data: line.booking ? [
      { userId: buyerId, type: "MARKET_BOOKING_CONFIRMED", title: "Your booking is confirmed", body: line.titleSnapshot + " with " + subOrders[0].seller.displayName + ", " + bookingWhen(line.booking) + ". " + cancelLine(line, line.booking), link: bookingPath(line.booking.id) },
      { userId: subOrders[0].seller.ownerUserId, type: "MARKET_NEW_BOOKING", title: "You have a new booking", body: line.titleSnapshot + ", " + bookingWhen(line.booking) + ".", link: sellerBookingsPath(subOrders[0].sellerId) },
    ] : [
      { userId: buyerId, type: "MARKET_ORDER_PAID", title: "Your order is confirmed", body: "We've got your payment and told the " + (subOrders.length === 1 ? "seller" : "sellers") + ".", link: buyerOrderPath(orderId) },
      ...subOrders.map((s) => ({ userId: s.seller.ownerUserId, type: "MARKET_NEW_ORDER", title: "You have a new order", body: "Someone bought from " + s.seller.displayName + ".", link: sellerPath(s.sellerId) })),
    ],
  });
  const nextAttemptAt = new Date();
  await tx.marketNotification.createMany({
    data: [
      { kind: "BUYER_ORDER_PAID", ref: paymentId, orderId, nextAttemptAt },
      ...subOrders.map((s) => ({ kind: "SELLER_NEW_ORDER", ref: s.id, orderId, subOrderId: s.id, nextAttemptAt })),
    ],
  });
}

export async function notifyLatePayment(tx: Tx, order: { id: string; buyerId: string; what: "order" | "booking" | "balance" | "refunded_balance" }): Promise<void> {
  const ended = { order: "The order had already ended, so it won't ship.", booking: "The time had already been given up, so you don't have a booking.", balance: "This booking was already closed when you paid the balance.", refunded_balance: "This booking was already refunded when you paid the balance." }[order.what];
  await tx.notification.create({
    data: { userId: order.buyerId, type: "MARKET_ORDER_LATE", title: "Your payment came in too late", body: ended + " We've told our team, and they'll " + (order.what === "balance" ? "sort it out with you." : "look at your refund."), link: buyerOrderPath(order.id) },
  });
  await alertAdmins(tx, order.id, "Marketplace payment came in late", order.what === "balance" ? "A buyer paid the balance of a booking that was already closed. Decide whether the seller gets it, or refund it." : order.what === "refunded_balance" ? "A buyer paid the balance of a booking that was already refunded. The seller can't be paid for it, so refund the balance." : "A buyer paid after their checkout ended. The " + order.what + " needs a refund.");
}

export type FulfilmentNotice = "ACCEPTED" | "SHIPPED" | "TRACKING_CHANGED" | "DELIVERED";

/**
 * Tells the buyer where their part of the order is, on the site. Shipping also saves
 * an email to send once the transaction commits. The delivery address is never in either.
 */
export async function notifyFulfilment(tx: Tx, subOrderId: string, notice: FulfilmentNotice, opts: { by?: "BUYER" | "AUTO" | "ADMIN" } = {}): Promise<void> {
  const sub = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: subOrderId },
    select: { id: true, orderId: true, carrier: true, order: { select: { buyerId: true } }, seller: { select: { displayName: true, ownerUserId: true } } },
  });
  const shop = sub.seller.displayName;
  const link = buyerOrderPath(sub.orderId);
  const buyer = { userId: sub.order.buyerId, link };
  if (notice === "ACCEPTED") {
    await tx.notification.create({ data: { ...buyer, type: "MARKET_ORDER_ACCEPTED", title: "Your order is being prepared", body: shop + " has your order and is getting it ready." } });
  } else if (notice === "SHIPPED") {
    await tx.notification.create({ data: { ...buyer, type: "MARKET_ORDER_SHIPPED", title: "Your order has shipped", body: shop + " sent your order with " + (sub.carrier ?? "the carrier") + ". The tracking number is on your order page." } });
    await tx.marketNotification.createMany({ data: [{ kind: "BUYER_ORDER_SHIPPED", ref: sub.id, orderId: sub.orderId, subOrderId: sub.id, nextAttemptAt: new Date() }], skipDuplicates: true });
  } else if (notice === "TRACKING_CHANGED") {
    await tx.notification.create({ data: { ...buyer, type: "MARKET_ORDER_TRACKING", title: "Tracking details changed", body: shop + " updated the tracking details for your order. Check your order page for the new ones." } });
  } else {
    // The buyer who pressed "I received it" already knows.
    if (opts.by !== "BUYER") await tx.notification.create({ data: { ...buyer, type: "MARKET_ORDER_DELIVERED", title: "Your order is marked as delivered", body: "We've marked your order from " + shop + " as delivered." } });
    await tx.notification.create({ data: { userId: sub.seller.ownerUserId, type: "MARKET_ORDER_DELIVERED", title: "An order was delivered", body: "An order from " + shop + " is marked as delivered. Your payout wait has started.", link: sellerOrderPath(sub.id) } });
  }
}

/** The buyer hears that a seller canceled, with what they get back, on the site and by email. */
export async function notifyCanceled(tx: Tx, a: { subOrderId: string; amountCents: number }): Promise<void> {
  const sub = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: a.subOrderId }, select: { orderId: true, order: { select: { buyerId: true } }, seller: { select: { displayName: true } } } });
  await tx.notification.create({
    data: { userId: sub.order.buyerId, type: "MARKET_ORDER_CANCELED", title: "Your order was canceled", body: sub.seller.displayName + " can't send your order, so we're refunding " + formatCents(a.amountCents) + ".", link: buyerOrderPath(sub.orderId) },
  });
  await tx.marketNotification.createMany({ data: [{ kind: "BUYER_ORDER_CANCELED", ref: a.subOrderId, orderId: sub.orderId, subOrderId: a.subOrderId, nextAttemptAt: new Date() }], skipDuplicates: true });
}

/** A refund an admin made. The buyer also gets an email. Each seller it touches hears about it on the site. */
export async function notifyRefunded(tx: Tx, a: { refundId: string; orderId: string; amountCents: number; subOrderIds: string[] }): Promise<void> {
  const order = await tx.marketOrder.findUniqueOrThrow({
    where: { id: a.orderId },
    select: { buyerId: true, paidAt: true, subOrders: { where: { id: { in: a.subOrderIds } }, orderBy: { id: "asc" }, select: { id: true, sellerId: true, seller: { select: { displayName: true, ownerUserId: true } }, lines: { select: { type: true } } } } },
  });
  const isBooking = order.subOrders.some((s) => s.lines.some((l) => l.type === "SERVICE"));
  const what = isBooking ? "booking" : "order";
  await tx.notification.createMany({
    data: [
      { userId: order.buyerId, type: "MARKET_ORDER_REFUNDED", title: "You've been refunded", body: "We sent " + formatCents(a.amountCents) + " back to your card. Your bank may take a few days to show it.", link: buyerOrderPath(a.orderId) },
      // Sellers never saw an order that was paid too late.
      ...(order.paidAt ? order.subOrders : []).map((s) => ({ userId: s.seller.ownerUserId, type: "MARKET_ORDER_REFUNDED", title: (isBooking ? "A " : "An ") + what + " was refunded", body: "We refunded a buyer for " + (isBooking ? "a " : "an ") + what + (isBooking ? " with " : " from ") + s.seller.displayName + ". Your earnings on it have changed.", link: isBooking ? sellerBookingsPath(s.sellerId) : sellerOrderPath(s.id) })),
    ],
  });
  await tx.marketNotification.createMany({ data: [{ kind: "BUYER_REFUNDED", ref: a.refundId, orderId: a.orderId, nextAttemptAt: new Date() }], skipDuplicates: true });
}

/** Written when it's sent, so it always goes to the current email address. */
async function buildEmail(n: { kind: string; ref: string; orderId: string; subOrderId: string | null }) {
  const notice = await bookingNoticeEmail(n);
  if (notice) return notice;
  const review = await reviewRequestEmail(n);
  if (review) return review;
  const order = await db.marketOrder.findUniqueOrThrow({
    where: { id: n.orderId },
    select: {
      totalCents: true, simulated: true, buyer: { select: { email: true } },
      subOrders: {
        orderBy: { id: "asc" },
        select: { id: true, sellerId: true, carrier: true, trackingNumber: true, seller: { select: { displayName: true, owner: { select: { email: true } } } }, lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true, termsSnapshot: true, booking: BOOKING } } },
      },
    },
  });
  const { totalCents, simulated } = order;
  const parts = order.subOrders.map((s) => ({ ...s, name: s.seller.displayName, items: s.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity })) }));
  const booked = order.subOrders[0].lines[0]?.booking;
  if (booked && (n.kind === "BUYER_ORDER_PAID" || n.kind === "SELLER_NEW_ORDER")) {
    const [part] = order.subOrders;
    const facts = { simulated, orderId: n.orderId, shopName: part.seller.displayName, title: part.lines[0].titleSnapshot, when: bookingWhen(booked), depositCents: booked.depositCents, balanceCents: booked.balanceCents };
    return n.kind === "BUYER_ORDER_PAID"
      ? { to: order.buyer.email, ...buildBookingPaidEmail({ ...facts, totalCents, canceling: cancelLine(part.lines[0], booked), url: siteOrigin() + bookingPath(booked.id) }) }
      : { to: part.seller.owner.email, ...buildNewBookingEmail({ ...facts, url: siteOrigin() + sellerBookingsPath(part.sellerId) }) };
  }
  if (n.kind === "BUYER_ORDER_PAID") {
    return { to: order.buyer.email, ...buildOrderPaidEmail({ orderId: n.orderId, totalCents, simulated, sellers: parts, url: siteOrigin() + buyerOrderPath(n.orderId) }) };
  }
  if (n.kind === "BUYER_REFUNDED") {
    const { amountCents } = await db.marketRefund.findUniqueOrThrow({ where: { id: n.ref }, select: { amountCents: true } });
    return { to: order.buyer.email, ...buildRefundEmail({ orderId: n.orderId, simulated, amountCents, url: siteOrigin() + buyerOrderPath(n.orderId) }) };
  }
  const part = parts.find((p) => p.id === n.subOrderId);
  if (n.kind === "BUYER_ORDER_CANCELED" && part) {
    const { amountCents } = await db.marketRefund.findUniqueOrThrow({ where: { nonce: "cancel:" + part.id }, select: { amountCents: true } });
    return { to: order.buyer.email, ...buildOrderCanceledEmail({ orderId: n.orderId, simulated, shopName: part.name, items: part.items, amountCents, url: siteOrigin() + buyerOrderPath(n.orderId) }) };
  }
  if (n.kind === "BUYER_ORDER_SHIPPED" && part?.carrier && part.trackingNumber) {
    return { to: order.buyer.email, ...buildOrderShippedEmail({ orderId: n.orderId, simulated, shopName: part.name, items: part.items, carrier: part.carrier, trackingNumber: part.trackingNumber, url: siteOrigin() + buyerOrderPath(n.orderId) }) };
  }
  if ((n.kind === "BUYER_CASE" || n.kind === "SELLER_CASE") && part) {
    // The case and the step, from notifyCase().
    const [caseId, step] = n.ref.split(":");
    const to = n.kind === "BUYER_CASE" ? "BUYER" : "SELLER";
    const notice = noticeText(step as CaseNoticeStep, to, part.name);
    if (!notice) throw new MarketError("notification_unknown", "There's no such case email.");
    return { to: to === "BUYER" ? order.buyer.email : part.seller.owner.email, ...buildCaseEmail({ notice, orderId: n.orderId, simulated, to, url: siteOrigin() + (to === "BUYER" ? buyerCasePath : sellerCasePath)(caseId) }) };
  }
  if (n.kind === "SELLER_CHARGEBACK" && part) {
    // The dispute and the step, from chargebacks.ts.
    const [chargebackId, step] = n.ref.split(":");
    const notice = sellerChargebackNotice(step as ChargebackStep, part.name);
    return { to: part.seller.owner.email, ...buildCaseEmail({ notice, orderId: n.orderId, simulated, to: "SELLER", url: siteOrigin() + sellerChargebackPath(chargebackId), button: "Open the dispute" }) };
  }
  if (n.kind !== "SELLER_NEW_ORDER" || !part) throw new MarketError("notification_unknown", "There's no such order email.");
  return { to: part.seller.owner.email, ...buildNewOrderEmail({ orderId: n.orderId, simulated, shopName: part.name, items: part.items, url: siteOrigin() + sellerPath(part.sellerId) }) };
}

/** Nobody else tries a row this soon after it was picked up. A run that died frees it by then. */
const CLAIM_MS = 10 * 60_000;
/** After this many tries only an admin can send it again. */
const MAX_ATTEMPTS = 6;

export interface SendReport {
  sent: number;
  failed: number;
}

/**
 * Sends the emails still waiting, oldest try first. Safe to run twice at once: each
 * row is picked up by one run. If a run dies between sending and saving that it
 * did, that one email goes out again. `retry` is for an admin: it doesn't wait for
 * the next try and has no limit on tries, but leaves alone what's being sent now.
 * One that's no longer true, such as a reminder of a canceled booking, is closed without being sent.
 */
export async function sendPendingMarketNotifications(opts: { limit?: number; orderId?: string; retry?: boolean; kinds?: string[]; stopAt?: number } = {}): Promise<SendReport> {
  const { limit = 50, orderId, retry = false, kinds, stopAt = Infinity } = opts;
  const now = new Date();
  const due: Prisma.MarketNotificationWhereInput = {
    sentAt: null,
    ...(retry ? { OR: [{ nextAttemptAt: { lte: now } }, { lastError: { not: null } }] } : { nextAttemptAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } }),
  };
  const rows = await db.marketNotification.findMany({ where: { ...due, ...(orderId ? { orderId } : {}), ...(kinds ? { kind: { in: kinds } } : {}) }, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], take: limit });
  const report: SendReport = { sent: 0, failed: 0 };
  for (const row of rows) {
    if (Date.now() > stopAt) break;
    const { count } = await db.marketNotification.updateMany({
      where: { ...due, id: row.id, attempts: row.attempts },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + CLAIM_MS), lastError: null },
    });
    if (count === 0) continue;
    let needed = true;
    try {
      const email = await buildEmail(row);
      if (email === NOT_NEEDED) needed = false;
      else await sendTransactionalEmail(email);
    } catch (err) {
      report.failed += 1;
      console.error("[market] order email failed:", row.orderId, row.kind, errorKind(err));
      // Longer each time: 10 minutes, then 20, and so on.
      await db.marketNotification.update({ where: { id: row.id }, data: { lastError: errorKind(err), nextAttemptAt: new Date(Date.now() + (row.attempts + 1) * CLAIM_MS) } });
      continue;
    }
    await db.marketNotification.update({ where: { id: row.id }, data: { sentAt: new Date(), lastError: needed ? null : NOT_NEEDED } });
    if (needed) report.sent += 1;
  }
  return report;
}
