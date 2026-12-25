// Small changes shared by everything that touches a paid order. Each one runs in
// the caller's transaction, after lockOrder().
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/** Parts that are shipped. A booking has its own pages, and nothing about it is accepted, sent or tracked. */
export const GOODS_PART = { lines: { none: { type: "SERVICE" } } } satisfies Prisma.MarketSubOrderWhereInput;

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
