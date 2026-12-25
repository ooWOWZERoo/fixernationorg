// Messages about an order. Notifications on the site are written in the caller's
// transaction. Emails are saved there too, as rows to send, and go out after it, so
// a crash can't lose either. The delivery address is never in any of them.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildNewOrderEmail, buildOrderPaidEmail } from "@/lib/emails/market-order";
import { siteOrigin } from "@/lib/site-origin";
import { errorKind } from "./connect-errors";
import { MarketError } from "./errors";
import { adminOrderPath, buyerOrderPath } from "./order-text";

type Tx = Prisma.TransactionClient;

const sellerPath = (sellerId: string) => "/account/seller?sellerId=" + encodeURIComponent(sellerId);

/** Shows up in every admin's notifications, with a link to the order. */
export async function alertAdmins(tx: Tx, orderId: string, title: string, body: string): Promise<void> {
  const admins = await tx.user.findMany({ where: { adminRole: { in: ["ADMIN", "SUPER_ADMIN"] } }, select: { id: true } });
  await tx.notification.createMany({ data: admins.map((a) => ({ userId: a.id, type: "MARKET_ORDER_REVIEW", title, body, link: adminOrderPath(orderId) })) });
}

/** For the buyer and every seller. Call it once, where the payment is recorded. */
export async function notifyPaidOrder(tx: Tx, orderId: string, paymentId: string): Promise<void> {
  const { buyerId, subOrders } = await tx.marketOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: { buyerId: true, subOrders: { orderBy: { id: "asc" }, select: { id: true, sellerId: true, seller: { select: { displayName: true, ownerUserId: true } } } } },
  });
  await tx.notification.createMany({
    data: [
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

export async function notifyLatePayment(tx: Tx, order: { id: string; buyerId: string }): Promise<void> {
  await tx.notification.create({
    data: { userId: order.buyerId, type: "MARKET_ORDER_LATE", title: "Your payment came in too late", body: "The order had already ended, so it won't ship. We've told our team, and they'll look at your refund.", link: buyerOrderPath(order.id) },
  });
  await alertAdmins(tx, order.id, "Marketplace payment came in late", "A buyer paid after their checkout ended. The order needs a refund.");
}

/** Written when it's sent, so it always goes to the current email address. */
async function buildEmail(n: { kind: string; orderId: string; subOrderId: string | null }) {
  const order = await db.marketOrder.findUniqueOrThrow({
    where: { id: n.orderId },
    select: {
      totalCents: true, simulated: true, buyer: { select: { email: true } },
      subOrders: {
        orderBy: { id: "asc" },
        select: { id: true, sellerId: true, seller: { select: { displayName: true, owner: { select: { email: true } } } }, lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } } },
      },
    },
  });
  const { totalCents, simulated } = order;
  const parts = order.subOrders.map((s) => ({ ...s, name: s.seller.displayName, items: s.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity })) }));
  if (n.kind === "BUYER_ORDER_PAID") {
    return { to: order.buyer.email, ...buildOrderPaidEmail({ orderId: n.orderId, totalCents, simulated, sellers: parts, url: siteOrigin() + buyerOrderPath(n.orderId) }) };
  }
  const part = parts.find((p) => p.id === n.subOrderId);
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
 */
export async function sendPendingMarketNotifications(opts: { limit?: number; orderId?: string; retry?: boolean } = {}): Promise<SendReport> {
  const { limit = 50, orderId, retry = false } = opts;
  const now = new Date();
  const due: Prisma.MarketNotificationWhereInput = {
    sentAt: null,
    ...(retry ? { OR: [{ nextAttemptAt: { lte: now } }, { lastError: { not: null } }] } : { nextAttemptAt: { lte: now }, attempts: { lt: MAX_ATTEMPTS } }),
  };
  const rows = await db.marketNotification.findMany({ where: { ...due, ...(orderId ? { orderId } : {}) }, orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }], take: limit });
  const report: SendReport = { sent: 0, failed: 0 };
  for (const row of rows) {
    const { count } = await db.marketNotification.updateMany({
      where: { ...due, id: row.id, attempts: row.attempts },
      data: { attempts: { increment: 1 }, nextAttemptAt: new Date(Date.now() + CLAIM_MS), lastError: null },
    });
    if (count === 0) continue;
    try {
      await sendTransactionalEmail(await buildEmail(row));
    } catch (err) {
      report.failed += 1;
      console.error("[market] order email failed:", row.orderId, row.kind, errorKind(err));
      // Longer each time: 10 minutes, then 20, and so on.
      await db.marketNotification.update({ where: { id: row.id }, data: { lastError: errorKind(err), nextAttemptAt: new Date(Date.now() + (row.attempts + 1) * CLAIM_MS) } });
      continue;
    }
    await db.marketNotification.update({ where: { id: row.id }, data: { sentAt: new Date() } });
    report.sent += 1;
  }
  return report;
}
