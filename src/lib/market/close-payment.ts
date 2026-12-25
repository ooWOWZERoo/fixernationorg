import type { Prisma } from "@prisma/client";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { lockSellerCalendar } from "./availability";
import { releaseHold } from "./bookings";
import { MarketError } from "./errors";
import { releaseVariantStock } from "./listing-stock";

/** The buyer started a new checkout, so this one is over. */
export const REPLACED_BY_BUYER = "replaced_by_buyer";

/**
 * Ends an open payment: the payment, its order and the seller parts close, and
 * the stock or the booked time goes back, with an audit entry. Returns false when the payment is no
 * longer open, so whoever got there first wins. For a booking's balance only the payment closes. Run it in a transaction.
 */
export async function closeOpenPayment(
  tx: Prisma.TransactionClient,
  a: { paymentId: string; outcome: "EXPIRED" | "CANCELED"; reason: string; by: AuditBy | "system"; now: Date },
): Promise<boolean> {
  // For a booking, the seller's lock comes before anything changes: opening another payment for it has to wait.
  const booked = await tx.booking.findFirst({ where: { orderLine: { subOrder: { order: { payments: { some: { id: a.paymentId } } } } } }, select: { sellerId: true } });
  if (booked) await lockSellerCalendar(tx, booked.sellerId);
  const { count } = await tx.marketPayment.updateMany({ where: { id: a.paymentId, status: "OPEN" }, data: { status: a.outcome } });
  if (count === 0) return false;
  const { orderId, kind } = await tx.marketPayment.findUniqueOrThrow({ where: { id: a.paymentId }, select: { orderId: true, kind: true } });
  if (kind === "BALANCE") {
    // The deposit is paid and the work is done. Only this way to pay ends, and the buyer can open another.
    await marketAuditTx(tx, "market.booking.balance_payment_closed", { ...(a.by === "system" ? { actor: "system" as const } : a.by), resource: "MarketOrder", resourceId: orderId, metadata: { paymentId: a.paymentId, outcome: a.outcome, reason: a.reason } });
    return true;
  }
  const order = await tx.marketOrder.updateMany({ where: { id: orderId, status: "PENDING" }, data: { status: a.outcome } });
  // An open payment on an order that isn't pending should be impossible. Undo everything and let someone look.
  if (order.count !== 1) throw new MarketError("order_not_pending", "The order for this payment isn't waiting to be paid.");
  await tx.marketSubOrder.updateMany({ where: { orderId, status: "PENDING" }, data: { status: "CANCELED", canceledAt: a.now, canceledBy: "system:market" } });
  const lines = await tx.marketOrderLine.findMany({ where: { subOrder: { orderId } }, select: { variantId: true, quantity: true, booking: { select: { id: true } } } });
  const stuck = await releaseVariantStock(tx, lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : [])));
  if (stuck) throw new MarketError("release_mismatch", "The stock held for option " + stuck + " doesn't match this order.");
  // Only now that the payment is closed: a time somebody could still pay for is never given away.
  const outcome = a.reason === REPLACED_BY_BUYER ? "CANCELED_BY_BUYER" as const : "EXPIRED" as const;
  for (const l of lines) if (l.booking) await releaseHold(tx, { bookingId: l.booking.id, outcome, by: a.by });
  await marketAuditTx(tx, "market.reservation.released", {
    ...(a.by === "system" ? { actor: "system" as const } : a.by),
    resource: "MarketOrder", resourceId: orderId,
    metadata: { paymentId: a.paymentId, outcome: a.outcome, reason: a.reason, lineCount: lines.length },
  });
  return true;
}
