// The payout job. Every day it marks old shipments as delivered and finishes anything
// an earlier run left open. On the payout day it also pays sellers. It never looks at
// the marketplace switches: people who already sold something still get paid. Only the
// pause on the Payouts page stops it, and refunds carry on even then. When there
// is nothing to do it never asks for Stripe, so an idle site needs no Stripe setup.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { runAutoDelivery, type AutoDeliveryReport } from "./auto-delivery";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { completeSubOrder } from "./fulfilment";
import { getGateway, type StripeGateway } from "./gateway";
import { payoutsDue } from "./payout-core";
import { auditRefusals, refuseOwnOrder } from "./party";
import { arePayoutsPaused } from "./payout-pause";
import { settleProcessingFee } from "./processing-fee";
import { runRefund, unfinishedRefunds } from "./refund";
import { releaseDueReserves } from "./reserve";
import { resumeReversal, resumeReversals, strandedReversals } from "./reversals";
import { getMarketRules } from "./rules";
import { assertSameMode, audited, owedOn, planPayout, resumeTransfers, sendTransfer, type PayoutBlock, type PayoutBy } from "./transfers";

export const LAST_SWEEP_KEY = "market.payout.lastSweepAt";

export async function lastSweepAt(): Promise<Date | null> {
  const row = await db.setting.findUnique({ where: { key: LAST_SWEEP_KEY }, select: { value: true } });
  const at = row ? new Date(row.value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

export interface DuePart {
  id: string;
  orderId: string;
  sellerId: string;
  shop: string;
  status: string;
  simulated: boolean;
  eligibleAt: Date;
  owedCents: number;
  held: boolean;
  /** The same rule as sellerCanBePaid(). */
  sellerActive: boolean;
  /** The shop has closed, so these are its last payouts. */
  sellerClosed: boolean;
  sellerReady: boolean;
  feePending: boolean;
}

/**
 * Parts whose wait is over and that still have money owed, or only need closing.
 * `ready` leaves out the ones that can't be paid yet. One that failed before goes
 * last, so it can't keep the others waiting.
 */
export function dueParts(a: { now: Date; limit: number; ready: boolean; simulated?: boolean }): Promise<DuePart[]> {
  const only = a.ready ? Prisma.sql`AND NOT d."held" AND d."sellerActive" AND d."sellerReady" AND (d."owedCents" > 0 OR d."status" = 'DELIVERED')` : Prisma.sql`AND d."owedCents" > 0`;
  const mode = a.simulated === undefined ? Prisma.empty : Prisma.sql`AND d."simulated" = ${a.simulated}`;
  return db.$queryRaw<DuePart[]>`
    SELECT d.* FROM (
      SELECT s."id", s."orderId", s."sellerId", v."displayName" AS "shop", s."status"::text AS "status", o."simulated", s."payoutEligibleAt" AS "eligibleAt",
        COALESCE((SELECT -SUM(e."amountCents") FROM "MarketLedgerEntry" e WHERE e."subOrderId" = s."id" AND e."account" = 'SELLER_PAYABLE'), 0)::int AS "owedCents",
        EXISTS (SELECT 1 FROM "MarketPayoutHold" h WHERE h."subOrderId" = s."id" AND h."releasedAt" IS NULL) AS "held",
        (v."status" = 'ACTIVE' OR (v."status" = 'CLOSED' AND v."suspendedAt" IS NULL)) AS "sellerActive",
        v."status" = 'CLOSED' AS "sellerClosed",
        (v."stripeTransfersActive" AND v."stripeAccountId" IS NOT NULL) AS "sellerReady",
        EXISTS (SELECT 1 FROM "MarketPayment" p WHERE p."orderId" = s."orderId" AND p."status" = 'PAID' AND p."processingFeeCents" IS NULL) AS "feePending",
        EXISTS (SELECT 1 FROM "MarketTransfer" t WHERE t."subOrderId" = s."id" AND t."status" = 'FAILED') AS "failedBefore"
      FROM "MarketSubOrder" s
      JOIN "MarketOrder" o ON o."id" = s."orderId"
      JOIN "Seller" v ON v."id" = s."sellerId"
      WHERE s."status" IN ('DELIVERED', 'COMPLETED') AND s."payoutEligibleAt" <= ${a.now}
    ) d WHERE TRUE ${only} ${mode}
    ORDER BY d."failedBefore", d."eligibleAt", d."id" LIMIT ${a.limit}`;
}

export interface PartResult {
  /** `paid` also covers a part whose money all went to an older debt. `closed` had nothing left to pay. */
  state: "paid" | "closed" | "skipped" | "failed" | "waiting";
  reason: PayoutBlock | null;
  sentCents: number;
  offsetCents: number;
}

/** Pays one part. Safe to run twice, or twice at once. */
export async function payPart(gateway: StripeGateway, a: { subOrderId: string; now: Date; by: PayoutBy }): Promise<PartResult> {
  const result = (state: PartResult["state"], over: Partial<PartResult> = {}): PartResult => ({ state, reason: null, sentCents: 0, offsetCents: 0, ...over });
  const sub = await db.marketSubOrder.findUnique({ where: { id: a.subOrderId }, select: { order: { select: { simulated: true, payments: { where: { status: "PAID", processingFeeCents: null }, select: { id: true } } } } } });
  if (!sub) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
  assertSameMode(gateway, sub.order.simulated);
  if (!(await resumeTransfers(gateway, { subOrderIds: [a.subOrderId], now: a.now, by: a.by }))) return result("waiting");
  if (!(await resumeReversals(gateway, { subOrderId: a.subOrderId }, a.by))) return result("waiting");
  // What the seller is owed isn't known until Stripe's own fee is.
  for (const p of sub.order.payments) if ((await settleProcessingFee(gateway, p.id)) === "pending") return result("skipped", { reason: "fee_pending" });

  const plan = await planPayout(a);
  if (plan.block) return result("skipped", { reason: plan.block });
  let sentCents = 0;
  let worst: "sent" | "failed" | "waiting" = "sent";
  for (const id of plan.transferIds) {
    const r = await sendTransfer(gateway, id, { resumed: false, now: a.now, by: a.by });
    if (r === "sent") sentCents += (await db.marketTransfer.findUniqueOrThrow({ where: { id }, select: { amountCents: true } })).amountCents;
    else if (worst !== "failed") worst = r;
  }
  const moved = { sentCents, offsetCents: plan.offsetCents };
  if (worst !== "sent") return result(worst, moved);
  const open = await db.marketTransfer.count({ where: { subOrderId: a.subOrderId, status: "PENDING" } });
  if (open === 0 && (await owedOn(db, a.subOrderId)) <= 0) await completeSubOrder({ subOrderId: a.subOrderId, now: a.now, by: a.by });
  return result(sentCents + plan.offsetCents > 0 ? "paid" : "closed", moved);
}

/** A Super Admin pays one part now instead of waiting for the payout day. Not for an order they bought or sold. */
export const payPartByHand = (a: { subOrderId: string; by: AuditBy }, loadGateway: () => Promise<StripeGateway> = getGateway): Promise<PartResult> =>
  auditRefusals(a.by, async () => {
    const sub = await db.marketSubOrder.findUnique({ where: { id: a.subOrderId }, select: { orderId: true } });
    if (!sub) throw new MarketRuleError("not_found", "That order doesn't exist.", 404);
    await refuseOwnOrder(db, a.by, sub.orderId, "payout_retry");
    return payPart(await loadGateway(), { subOrderId: a.subOrderId, now: new Date(), by: a.by });
  });

export interface SweepReport {
  delivery: AutoDeliveryReport;
  /** Payouts are paused, so nothing was paid or released. */
  paused: boolean;
  /** Reserves whose time was up. That happens every day, and the money goes out on the payout day. */
  reservesReleased: number;
  reservesReleasedCents: number;
  /** False on a day that isn't a payout day. */
  payoutsRan: boolean;
  paid: number;
  sentCents: number;
  offsetCents: number;
  failed: number;
  /** Stripe's answer isn't clear yet. */
  waiting: number;
  skipped: Partial<Record<PayoutBlock | "wrong_stripe_mode", number>>;
  /** There's more to do than one run gets through. */
  more: boolean;
}

export interface SweepOptions {
  now?: Date;
  limit?: number;
  /** Pays sellers whatever day it is. For "Run now", which only a Super Admin can press. */
  force?: boolean;
  by?: PayoutBy;
  loadGateway?: () => Promise<StripeGateway>;
  /** Stop starting new work after this long, so the job isn't cut off halfway. */
  budgetMs?: number;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

export async function runPayoutSweep(opts: SweepOptions = {}): Promise<SweepReport> {
  const { force = false, by = "system", loadGateway = getGateway, budgetMs = 40_000 } = opts;
  const now = opts.now ?? new Date();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const stopAt = Date.now() + budgetMs;
  const delivery = await runAutoDelivery({ now, by });
  const report: SweepReport = { delivery, paused: false, reservesReleased: 0, reservesReleasedCents: 0, payoutsRan: false, paid: 0, sentCents: 0, offsetCents: 0, failed: 0, waiting: 0, skipped: {}, more: false };
  let gateway: StripeGateway | null = null;
  const stripe = async () => (gateway ??= await loadGateway());

  await finishOpenWork(stripe, { now, by, limit, stopAt, report });

  if (await arePayoutsPaused()) return { ...report, paused: true };
  const reserves = await releaseDueReserves({ now, by, limit, stopAt });
  report.reservesReleased = reserves.released;
  report.reservesReleasedCents = reserves.cents;
  report.more = reserves.more;

  const { payoutCadence } = await getMarketRules(["payoutCadence"]);
  if (!force && !payoutsDue(now, await lastSweepAt(), payoutCadence)) return report;
  report.payoutsRan = true;
  if ((await dueParts({ now, limit: 1, ready: true })).length > 0) {
    const gw = await stripe();
    const simulated = gw.kind === "simulated";
    const wrongMode = await dueParts({ now, limit, ready: true, simulated: !simulated });
    if (wrongMode.length > 0) report.skipped.wrong_stripe_mode = wrongMode.length;
    const parts = await dueParts({ now, limit: limit + 1, ready: true, simulated });
    if (parts.length > limit) report.more = true;
    for (const part of parts.slice(0, limit)) {
      if (Date.now() > stopAt) {
        report.more = true;
        break;
      }
      try {
        const r = await payPart(gw, { subOrderId: part.id, now, by });
        report.sentCents += r.sentCents;
        report.offsetCents += r.offsetCents;
        if (r.state === "paid") report.paid += 1;
        else if (r.state === "failed" || r.state === "waiting") report[r.state] += 1;
        else if (r.reason) report.skipped[r.reason] = (report.skipped[r.reason] ?? 0) + 1;
      } catch (err) {
        report.failed += 1;
        console.error("[market] payout failed:", part.id, errorKind(err));
      }
    }
  }
  await db.$transaction(async (tx) => {
    // Paused halfway counts as unfinished: the first run after the pause picks it up.
    report.paused = await arePayoutsPaused(tx);
    // With more to do, tomorrow's run carries on instead of waiting a week.
    if (!report.more && !report.paused) await tx.setting.upsert({ where: { key: LAST_SWEEP_KEY }, create: { key: LAST_SWEEP_KEY, value: now.toISOString() }, update: { value: now.toISOString() } });
    const { delivery: _delivery, ...counts } = report;
    await marketAuditTx(tx, "market.payout.swept", { ...audited(by), resource: "MarketTransfer", resourceId: "sweep", metadata: { ...counts, force } });
  });
  return report;
}

interface OpenWork {
  now: Date;
  by: PayoutBy;
  limit: number;
  stopAt: number;
  report: SweepReport;
}

/** Transfers, refunds and reversals a run started and never confirmed. Checked every day, because the money may already have moved. */
async function finishOpenWork(stripe: () => Promise<StripeGateway>, w: OpenWork): Promise<void> {
  const open = await db.marketTransfer.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, take: w.limit, select: { id: true, simulated: true } });
  for (const t of open) {
    if (Date.now() > w.stopAt) return;
    try {
      const gateway = await stripe();
      if (t.simulated === (gateway.kind === "simulated")) await sendTransfer(gateway, t.id, { resumed: true, now: w.now, by: w.by });
    } catch (err) {
      console.error("[market] unfinished transfer not checked:", t.id, errorKind(err));
    }
  }
  for (const r of await unfinishedRefunds(w.limit)) {
    if (Date.now() > w.stopAt) return;
    try {
      const gateway = await stripe();
      if (r.simulated === (gateway.kind === "simulated")) await runRefund(gateway, r.id, { resumed: true, by: w.by });
    } catch (err) {
      console.error("[market] unfinished refund not checked:", r.id, errorKind(err));
    }
  }
  for (const r of await strandedReversals({ limit: w.limit })) {
    if (Date.now() > w.stopAt) return;
    try {
      const gateway = await stripe();
      if (r.transfer.simulated === (gateway.kind === "simulated")) await resumeReversal(gateway, r.id, w.by);
    } catch (err) {
      console.error("[market] unfinished reversal not checked:", r.id, errorKind(err));
    }
  }
}
