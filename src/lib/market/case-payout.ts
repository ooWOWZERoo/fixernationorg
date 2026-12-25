// Where one seller's money for their part of an order is, for what a case says about it.
import type { Prisma } from "@prisma/client";
import type { CasePayout } from "./case-text";
import { owedOn } from "./transfers";

/**
 * `sent` wins over `held`: a hold can't call back money that has gone out. A transfer still waiting for Stripe's answer
 * counts, because a hold can't stop that either. So does a finished part with nothing owed, whose money paid an older debt.
 */
export async function casePayout(tx: Prisma.TransactionClient, subOrderId: string): Promise<CasePayout> {
  const s = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: subOrderId },
    select: {
      status: true,
      holds: { where: { reason: "CASE", releasedAt: null }, select: { id: true }, take: 1 },
      transfers: { where: { status: { in: ["SENT", "PENDING"] } }, select: { amountCents: true, reversedCents: true } },
    },
  });
  if (s.transfers.some((t) => t.amountCents > t.reversedCents)) return "sent";
  if (s.status === "COMPLETED" && (await owedOn(tx, subOrderId)) <= 0) return "sent";
  return s.holds.length > 0 ? "held" : "free";
}
