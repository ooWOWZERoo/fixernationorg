// What the Payouts page shows. Read-only, and it never asks Stripe.
import type { PayoutHoldReason, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { MarketRuleError } from "./errors";
import { dueParts, lastSweepAt, type DuePart } from "./payout";
import { latestPayoutDay, nextPayoutDay, payoutsDue } from "./payout-core";
import { loadPause } from "./payout-pause";
import { reserveLeft } from "./reserve-core";
import { getMarketRules, readRule } from "./rules";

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
  const [when, pause, due, failed, owing, unfinished] = await Promise.all([
    schedule(now),
    loadPause(),
    dueParts({ now, limit: MAX_ROWS + 1, ready: false }),
    failedTransfers(),
    debts(),
    db.marketTransfer.count({ where: { status: "PENDING" } }),
  ]);
  const rows = due.slice(0, MAX_ROWS).map((p) => ({ id: p.id, orderId: p.orderId, shop: p.shop, simulated: p.simulated, closed: p.sellerClosed, eligibleAt: p.eligibleAt.toISOString(), owedCents: p.owedCents, wait: waitReason(p) }));
  const ready = rows.filter((r) => r.wait === null);
  return {
    schedule: when,
    /** Null when payouts are running as usual. */
    pause,
    due: rows,
    moreDue: due.length > MAX_ROWS,
    /** Whatever else they wait for. With `moreDue` it's at least this many. */
    feePendingCount: due.slice(0, MAX_ROWS).filter((p) => p.feePending).length,
    readyCount: ready.length,
    readyCents: ready.reduce((n, r) => n + r.owedCents, 0),
    unfinished,
    failed: failed.map((f) => ({ ...f, updatedAt: f.updatedAt.toISOString() })),
    debts: owing,
  };
}
export type PayoutConsole = Awaited<ReturnType<typeof loadPayoutConsole>>;

const HOLD_SELECT = { id: true, reason: true, note: true, placedAt: true, seller: { select: { displayName: true } }, subOrder: { select: { orderId: true, order: { select: { simulated: true } } } } } satisfies Prisma.MarketPayoutHoldSelect;
const holdRow = (h: Prisma.MarketPayoutHoldGetPayload<{ select: typeof HOLD_SELECT }>) => ({ id: h.id, reason: h.reason, note: h.note, placedAt: h.placedAt.toISOString(), shop: h.seller.displayName, orderId: h.subOrder.orderId, simulated: h.subOrder.order.simulated });

/** Open holds that have waited longer than the owner's review time, oldest first. Null while that time isn't set. */
async function loadOldHolds(now: Date) {
  const days = await readRule("holdReviewDays");
  if (days === null) return null;
  const where = { releasedAt: null, placedAt: { lt: new Date(now.getTime() - days * 86_400_000) } };
  const [count, rows] = await Promise.all([
    db.marketPayoutHold.count({ where }),
    db.marketPayoutHold.findMany({ where, orderBy: [{ placedAt: "asc" }, { id: "asc" }], take: MAX_ROWS, select: HOLD_SELECT }),
  ]);
  return { days, count, holds: rows.map(holdRow) };
}

/** Open holds with a count for each reason, and the reserves that still have money in them. `reason` narrows the list, not the counts. */
export async function loadHeldMoney(a: { reason?: PayoutHoldReason } = {}, now: Date = new Date()) {
  const [old, counts, holds, sums, reserves] = await Promise.all([
    loadOldHolds(now),
    db.marketPayoutHold.groupBy({ by: ["reason"], where: { releasedAt: null }, _count: { _all: true }, orderBy: { reason: "asc" } }),
    db.marketPayoutHold.findMany({
      where: { releasedAt: null, ...(a.reason ? { reason: a.reason } : {}) }, orderBy: [{ placedAt: "desc" }, { id: "desc" }], take: MAX_ROWS,
      select: HOLD_SELECT,
    }),
    db.marketSellerReserve.groupBy({ by: ["simulated"], where: { status: "HELD" }, orderBy: { simulated: "asc" }, _count: { _all: true }, _sum: { heldCents: true, consumedCents: true, releasedCents: true } }),
    db.marketSellerReserve.findMany({ where: { status: "HELD" }, orderBy: [{ releaseAt: "asc" }, { id: "asc" }], take: MAX_ROWS, include: { seller: { select: { displayName: true } }, subOrder: { select: { orderId: true } } } }),
  ]);
  return {
    byReason: counts.map((c) => ({ reason: c.reason, count: c._count._all })),
    holds: holds.map(holdRow),
    old,
    reserveCount: sums.reduce((n, r) => n + r._count._all, 0),
    /** Real money first. Test money is never added to it. */
    reserveTotals: sums.map((r) => ({ simulated: r.simulated, count: r._count._all, cents: reserveLeft({ heldCents: r._sum.heldCents ?? 0, consumedCents: r._sum.consumedCents ?? 0, releasedCents: r._sum.releasedCents ?? 0 }) })),
    reserves: reserves.map((r) => ({ id: r.id, orderId: r.subOrder.orderId, shop: r.seller.displayName, heldCents: r.heldCents, usedCents: r.consumedCents, leftCents: reserveLeft(r), releaseAt: r.releaseAt.toISOString(), simulated: r.simulated })),
  };
}
export type HeldMoney = Awaited<ReturnType<typeof loadHeldMoney>>;
