// When a booking's seller can be paid. The work is done and paid for, or the deposit is theirs to keep, so the
// one payout wait starts here. The payout run does the rest, with its own holds, pause and reserves.
import type { Prisma } from "@prisma/client";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketError } from "./errors";
import { payoutEligibleAt } from "./fulfilment-core";
import { getPolicyNumber } from "./policy";
import { newSellerExtraDays } from "./reserve-core";
import { getMarketRules } from "./rules";

type Tx = Prisma.TransactionClient;

/**
 * The seller's part becomes payable `serviceReleaseDays` from `from`, or after the longer wait for a new seller (R7). It is
 * the only wait: goods wait `payoutDelayDays`, services don't add that. Call lockOrder() first.
 */
export async function startPayoutWait(tx: Tx, a: { bookingId: string; subOrderId: string; from: Date; why: string; by: AuditBy | "system" }): Promise<Date> {
  const rules = await getMarketRules(["payoutDelayDays", "serviceReleaseDays", "newSellerDelayDays", "newSellerPeriodDays"], tx);
  const sub = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: a.subOrderId },
    select: { orderId: true, sellerId: true, seller: { select: { tier: true, activatedAt: true } }, lines: { select: { termsSnapshot: true } } },
  });
  const eligibleAt = payoutEligibleAt({
    deliveredAt: a.from, snapshot: rules.serviceReleaseDays, tier: sub.seller.tier, activatedAt: sub.seller.activatedAt, rules,
    newSellerExtraDays: newSellerExtraDays(sub.lines.map((l) => l.termsSnapshot), await getPolicyNumber("holds.newSellerDays", tx)),
  });
  // Only from paid: a part that was refunded or canceled never becomes payable.
  const { count } = await tx.marketSubOrder.updateMany({ where: { id: a.subOrderId, status: "PAID" }, data: { status: "DELIVERED", deliveredAt: a.from, payoutEligibleAt: eligibleAt } });
  if (count !== 1) throw new MarketError("payment_mismatch", "This booking's part of the order isn't waiting to be finished.");
  await tx.booking.update({ where: { id: a.bookingId }, data: { autoReleaseAt: eligibleAt } });
  await marketAuditTx(tx, "market.booking.payout_wait_started", {
    ...(a.by === "system" ? { actor: "system" as const } : a.by), resource: "Booking", resourceId: a.bookingId,
    metadata: { orderId: sub.orderId, subOrderId: a.subOrderId, sellerId: sub.sellerId, why: a.why, payoutEligibleAt: eligibleAt },
  });
  return eligibleAt;
}
