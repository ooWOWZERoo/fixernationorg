import type { Prisma } from "@prisma/client";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketError } from "./errors";
import { releaseVariantStock } from "./listing-stock";

/**
 * Ends an open payment: the payment, its order and the seller parts close, and
 * the stock goes back, with an audit entry. Returns false when the payment is no
 * longer open, so whoever got there first wins. Run it in a transaction.
 */
export async function closeOpenPayment(
  tx: Prisma.TransactionClient,
  a: { paymentId: string; outcome: "EXPIRED" | "CANCELED"; reason: string; by: AuditBy | "system"; now: Date },
): Promise<boolean> {
  const { count } = await tx.marketPayment.updateMany({ where: { id: a.paymentId, status: "OPEN" }, data: { status: a.outcome } });
  if (count === 0) return false;
  const { orderId } = await tx.marketPayment.findUniqueOrThrow({ where: { id: a.paymentId }, select: { orderId: true } });
  const order = await tx.marketOrder.updateMany({ where: { id: orderId, status: "PENDING" }, data: { status: a.outcome } });
  // An open payment on an order that isn't pending should be impossible. Undo everything and let someone look.
  if (order.count !== 1) throw new MarketError("order_not_pending", "The order for this payment isn't waiting to be paid.");
  await tx.marketSubOrder.updateMany({ where: { orderId, status: "PENDING" }, data: { status: "CANCELED", canceledAt: a.now, canceledBy: "system:market" } });
  const lines = await tx.marketOrderLine.findMany({ where: { subOrder: { orderId } }, select: { variantId: true, quantity: true } });
  const stuck = await releaseVariantStock(tx, lines.flatMap((l) => (l.variantId ? [{ variantId: l.variantId, quantity: l.quantity }] : [])));
  if (stuck) throw new MarketError("release_mismatch", "The stock held for option " + stuck + " doesn't match this order.");
  await marketAuditTx(tx, "market.reservation.released", {
    ...(a.by === "system" ? { actor: "system" as const } : a.by),
    resource: "MarketOrder", resourceId: orderId,
    metadata: { paymentId: a.paymentId, outcome: a.outcome, reason: a.reason, lineCount: lines.length },
  });
  return true;
}
