// Messages after a payment is recorded. The delivery address is never in any of them.
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildNewOrderEmail, buildOrderPaidEmail } from "@/lib/emails/market-order";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { errorKind } from "./connect-errors";

export const buyerOrderPath = (orderId: string) => "/account/market-orders/" + encodeURIComponent(orderId);
export const adminOrderPath = (orderId: string) => "/admin/market/orders/" + encodeURIComponent(orderId);

async function email(what: string, to: string, message: { subject: string; html: string; text: string }): Promise<void> {
  try {
    await sendTransactionalEmail({ to, ...message });
  } catch (err) {
    console.error("[market] " + what + " email failed:", errorKind(err));
  }
}

export async function notifyPaidOrder(orderId: string): Promise<void> {
  const order = await db.marketOrder.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      buyerId: true, totalCents: true, simulated: true, buyer: { select: { email: true } },
      subOrders: {
        orderBy: { id: "asc" },
        select: {
          sellerId: true, seller: { select: { displayName: true, ownerUserId: true, owner: { select: { email: true } } } },
          lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } },
        },
      },
    },
  });
  const origin = siteOrigin();
  const sellers = order.subOrders.map((s) => ({ name: s.seller.displayName, items: s.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity })) }));
  await createNotification(order.buyerId, "MARKET_ORDER_PAID", "Your order is confirmed", "We've got your payment and told the " + (sellers.length === 1 ? "seller" : "sellers") + ".", buyerOrderPath(orderId));
  await email("buyer order", order.buyer.email, buildOrderPaidEmail({ orderId, totalCents: order.totalCents, simulated: order.simulated, sellers, url: origin + buyerOrderPath(orderId) }));
  for (const [i, s] of order.subOrders.entries()) {
    const path = "/account/seller?sellerId=" + encodeURIComponent(s.sellerId);
    await createNotification(s.seller.ownerUserId, "MARKET_NEW_ORDER", "You have a new order", "Someone bought from " + s.seller.displayName + ".", path);
    await email("seller order", s.seller.owner.email, buildNewOrderEmail({ orderId, simulated: order.simulated, shopName: s.seller.displayName, items: sellers[i].items, url: origin + path }));
  }
}

/** Shows up in every admin's notifications, with a link to the order. */
export async function alertAdmins(orderId: string, title: string, body: string): Promise<void> {
  const admins = await db.user.findMany({ where: { adminRole: { in: ["ADMIN", "SUPER_ADMIN"] } }, select: { id: true } });
  await Promise.all(admins.map((a) => createNotification(a.id, "MARKET_ORDER_REVIEW", title, body, adminOrderPath(orderId))));
}

export async function notifyLatePayment(orderId: string): Promise<void> {
  const { buyerId } = await db.marketOrder.findUniqueOrThrow({ where: { id: orderId }, select: { buyerId: true } });
  await createNotification(buyerId, "MARKET_ORDER_LATE", "Your payment came in too late", "The order had already ended, so it won't ship. We've told our team, and they'll look at your refund.", buyerOrderPath(orderId));
  await alertAdmins(orderId, "Marketplace payment came in late", "A buyer paid after their checkout ended. The order needs a refund.");
}
