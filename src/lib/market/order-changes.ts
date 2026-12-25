// Small changes shared by everything that touches a paid order. Each one runs in
// the caller's transaction, after lockOrder().
import type { PayoutHoldReason, Prisma } from "@prisma/client";
import { marketAuditTx, type AuditBy } from "./audit-row";

type Tx = Prisma.TransactionClient;

/** Payments, fees, holds and reviews on one order take turns until the transaction ends. */
export async function lockOrder(tx: Pick<Tx, "$queryRaw">, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${orderId}))`;
}

/** Puts the order in the admin queue. An earlier reason that nobody has dealt with is kept. False when it already says this. */
export async function flagForReview(tx: Tx, orderId: string, reason: string): Promise<boolean> {
  const { reviewReason } = await tx.marketOrder.findUniqueOrThrow({ where: { id: orderId }, select: { reviewReason: true } });
  if (reviewReason?.split("\n").includes(reason)) return false;
  await tx.marketOrder.update({ where: { id: orderId }, data: { reviewReason: reviewReason ? reviewReason + "\n" + reason : reason } });
  return true;
}

/**
 * Stops payouts on every seller's part of the order. One that already has this
 * hold keeps it, so running it twice adds nothing. Returns how many were added.
 */
export async function holdWholeOrder(
  tx: Tx,
  a: { orderId: string; reason: PayoutHoldReason; refId?: string; note: string; by: AuditBy | "system"; now: Date },
): Promise<number> {
  const refId = a.refId ?? "";
  const subOrders = await tx.marketSubOrder.findMany({ where: { orderId: a.orderId }, select: { id: true, sellerId: true }, orderBy: { id: "asc" } });
  let placed = 0;
  for (const s of subOrders) {
    if (await tx.marketPayoutHold.findFirst({ where: { subOrderId: s.id, reason: a.reason, refId, releasedAt: null }, select: { id: true } })) continue;
    const hold = await tx.marketPayoutHold.create({
      data: { subOrderId: s.id, sellerId: s.sellerId, reason: a.reason, refId, note: a.note, placedBy: a.by === "system" ? "system:market" : a.by.actor.id ?? "unknown", placedAt: a.now },
      select: { id: true },
    });
    await marketAuditTx(tx, "market.payout_hold.placed", {
      ...(a.by === "system" ? { actor: "system" as const } : a.by),
      resource: "MarketPayoutHold", resourceId: hold.id,
      metadata: { orderId: a.orderId, subOrderId: s.id, sellerId: s.sellerId, reason: a.reason, refId },
    });
    placed += 1;
  }
  return placed;
}
