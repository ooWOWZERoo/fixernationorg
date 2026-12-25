// What the Payouts page shows. Read-only, and it never asks Stripe.
import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";
import { dueParts, lastSweepAt, type DuePart } from "./payout";
import { latestPayoutDay, nextPayoutDay, payoutsDue } from "./payout-core";
import { getMarketRules } from "./rules";

const MAX_ROWS = 100;

export type WaitReason = "held" | "seller_not_active" | "seller_not_ready" | "fee_pending";
const waitReason = (p: DuePart): WaitReason | null =>
  p.held ? "held" : !p.sellerActive ? "seller_not_active" : !p.sellerReady ? "seller_not_ready" : p.feePending ? "fee_pending" : null;

async function schedule(now: Date) {
  const last = await lastSweepAt();
  try {
    const { payoutCadence } = await getMarketRules(["payoutCadence"]);
    const due = payoutsDue(now, last, payoutCadence);
    return { lastSweepAt: last?.toISOString() ?? null, due, next: (due ? latestPayoutDay(now, payoutCadence) : nextPayoutDay(now, payoutCadence)).toISOString(), problem: null };
  } catch (err) {
    if (err instanceof MarketRuleError) return { lastSweepAt: last?.toISOString() ?? null, due: false, next: null, problem: err.message };
    throw err;
  }
}

interface FailedRow {
  id: string;
  subOrderId: string;
  orderId: string;
  shop: string;
  amountCents: number;
  failure: string | null;
  simulated: boolean;
  updatedAt: Date;
}

/** The latest try for a part failed, and its money is still owed. */
const failedTransfers = () => db.$queryRaw<FailedRow[]>`
  SELECT t."id", t."subOrderId", s."orderId", v."displayName" AS "shop", t."amountCents", t."failure", t."simulated", t."updatedAt"
  FROM "MarketTransfer" t
  JOIN "MarketSubOrder" s ON s."id" = t."subOrderId"
  JOIN "Seller" v ON v."id" = t."sellerId"
  WHERE t."status" = 'FAILED' AND s."status" IN ('DELIVERED', 'COMPLETED')
    AND NOT EXISTS (SELECT 1 FROM "MarketTransfer" n WHERE n."subOrderId" = t."subOrderId" AND (n."createdAt", n."id") > (t."createdAt", t."id"))
    AND (SELECT COALESCE(SUM(e."amountCents"), 0) FROM "MarketLedgerEntry" e WHERE e."subOrderId" = t."subOrderId" AND e."account" = 'SELLER_PAYABLE') < 0
  ORDER BY t."updatedAt" DESC LIMIT ${MAX_ROWS}`;

export interface DebtRow {
  subOrderId: string;
  orderId: string;
  sellerId: string;
  shop: string;
  cents: number;
  simulated: boolean;
}

/** What sellers owe us, one row per part of an order, largest first. */
const debts = () => db.$queryRaw<DebtRow[]>`
  SELECT s."id" AS "subOrderId", s."orderId", s."sellerId", v."displayName" AS "shop", SUM(e."amountCents")::int AS "cents", o."simulated"
  FROM "MarketLedgerEntry" e
  JOIN "MarketSubOrder" s ON s."id" = e."subOrderId"
  JOIN "MarketOrder" o ON o."id" = s."orderId"
  JOIN "Seller" v ON v."id" = s."sellerId"
  WHERE e."account" = 'SELLER_PAYABLE'
  GROUP BY s."id", v."displayName", o."simulated" HAVING SUM(e."amountCents") > 0
  ORDER BY "cents" DESC, s."id" LIMIT ${MAX_ROWS}`;

export async function loadPayoutConsole(now: Date = new Date()) {
  const [when, due, failed, owing, holds, unfinished] = await Promise.all([
    schedule(now),
    dueParts({ now, limit: MAX_ROWS + 1, ready: false }),
    failedTransfers(),
    debts(),
    db.marketPayoutHold.findMany({
      where: { releasedAt: null }, orderBy: [{ placedAt: "desc" }, { id: "desc" }], take: MAX_ROWS,
      select: { id: true, reason: true, note: true, placedAt: true, seller: { select: { displayName: true } }, subOrder: { select: { orderId: true, order: { select: { simulated: true } } } } },
    }),
    db.marketTransfer.count({ where: { status: "PENDING" } }),
  ]);
  const rows = due.slice(0, MAX_ROWS).map((p) => ({ id: p.id, orderId: p.orderId, shop: p.shop, simulated: p.simulated, eligibleAt: p.eligibleAt.toISOString(), owedCents: p.owedCents, wait: waitReason(p) }));
  const ready = rows.filter((r) => r.wait === null);
  return {
    schedule: when,
    due: rows,
    moreDue: due.length > MAX_ROWS,
    /** Whatever else they wait for. With `moreDue` it's at least this many. */
    feePendingCount: due.slice(0, MAX_ROWS).filter((p) => p.feePending).length,
    readyCount: ready.length,
    readyCents: ready.reduce((n, r) => n + r.owedCents, 0),
    unfinished,
    failed: failed.map((f) => ({ ...f, updatedAt: f.updatedAt.toISOString() })),
    debts: owing,
    holds: holds.map((h) => ({ id: h.id, reason: h.reason, note: h.note, placedAt: h.placedAt.toISOString(), shop: h.seller.displayName, orderId: h.subOrder.orderId, simulated: h.subOrder.order.simulated })),
  };
}
export type PayoutConsole = Awaited<ReturnType<typeof loadPayoutConsole>>;
