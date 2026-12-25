// Marks shipped parts as delivered once enough days have passed. It only reads and writes
// our own database: it never asks Stripe for anything, so it can run when Stripe can't be
// reached, and on any site whatever its Stripe mode. The payout sweep calls it, and so does the
// admin button. Run it twice and the second run finds nothing to do.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { errorKind } from "./connect-errors";
import { autoDeliveryCutoff } from "./fulfilment-core";
import { recordDelivery, type FulfilmentBy } from "./fulfilment";
import { lockOrder } from "./order-changes";
import { getMarketRules } from "./rules";

export interface AutoDeliveryReport {
  /** Parts that were due and free to deliver, up to the limit. */
  checked: number;
  delivered: number;
  /** Due, but left alone because a payout hold is on them. */
  held: number;
  /** One that went wrong. The next run tries it again. */
  failed: number;
  /** True when there may be more than this run looked at. */
  more: boolean;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const noActiveHold: Prisma.MarketSubOrderWhereInput = { holds: { none: { releasedAt: null } } };

export async function runAutoDelivery(opts: { now?: Date; limit?: number; by?: FulfilmentBy } = {}): Promise<AutoDeliveryReport> {
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const by = opts.by ?? "system";
  // Stops here with a plain message when a rule isn't set. Never falls back to a number.
  const rules = await getMarketRules(["autoDeliveryDays", "payoutDelayDays", "newSellerDelayDays", "newSellerPeriodDays"]);
  const cutoff = autoDeliveryCutoff(now, rules.autoDeliveryDays);
  const due: Prisma.MarketSubOrderWhereInput = { status: "SHIPPED", shippedAt: { lte: cutoff }, order: { paidAt: { not: null } } };

  const [rows, held] = await Promise.all([
    db.marketSubOrder.findMany({ where: { ...due, ...noActiveHold }, orderBy: [{ shippedAt: "asc" }, { id: "asc" }], take: limit + 1, select: { id: true, orderId: true } }),
    db.marketSubOrder.count({ where: { ...due, holds: { some: { releasedAt: null } } } }),
  ]);
  const batch = rows.slice(0, limit);
  const report: AutoDeliveryReport = { checked: batch.length, delivered: 0, held, failed: 0, more: rows.length > limit };

  for (const row of batch) {
    try {
      const done = await db.$transaction(async (tx) => {
        await lockOrder(tx, row.orderId);
        // Looked at again under the lock: a hold or a buyer's click may have come in since the list was made.
        return recordDelivery(tx, { subOrderId: row.id, now, deliveredBy: "AUTO", rules, by, guard: { shippedAt: { lte: cutoff }, ...noActiveHold } });
      }, { timeout: 30_000, maxWait: 10_000 });
      if (done) report.delivered += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] automatic delivery failed:", row.id, errorKind(err));
    }
  }
  return report;
}
