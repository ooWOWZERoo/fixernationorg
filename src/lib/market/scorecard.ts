// Seller scorecards (SP-M5g): reads orders, cases and bank disputes, works the numbers out in scorecard-core.ts, and keeps
// one row per seller and period. A row is a cache. The records it counts stay the truth, so computing a period again replaces
// its row. Nothing here changes a seller, an order or any money, and nothing is public.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAudit } from "./audit";
import type { AuditBy } from "./audit-row";
import { getPolicy, getPolicyNumber } from "./policy";
import {
  METRIC_KEYS, buildScorecard, caseResolvedForBuyer, informCount, informLevel, localDay, lostNonFraudChargeback, pickOrders, rollingPeriod, sellerCanceled, showCard, yearPeriod,
  type CaseFact, type InformCount, type InformFact, type InformLevel, type MetricKey, type Metrics, type Period, type Scorecard, type ShownCard, type SubFact,
} from "./scorecard-core";
import { loadRating } from "./scorecard-rating";

const PAGE_SIZE = 25;
const BATCH = 100;
const RUN_BUDGET_MS = 200_000;
const RESOURCE = "MarketSellerScorecard";

// ---- The owner's switches ----

export interface ScorecardPolicy {
  metrics: MetricKey[];
  minOrders: number;
  defectTargetBps: number;
}

/** Null while any of the three scorecard values is unset: scorecards stay off, and nothing stands in for a missing value. */
export async function loadScorecardPolicy(): Promise<ScorecardPolicy | null> {
  const [metrics, minOrders, defectTargetBps] = await Promise.all([getPolicy("scorecard.metrics"), getPolicyNumber("scorecard.minOrders"), getPolicyNumber("scorecard.defectTargetBps")]);
  if (!metrics.configured || !Array.isArray(metrics.value) || minOrders === null || defectTargetBps === null) return null;
  const keys = metrics.value.filter((k): k is MetricKey => (METRIC_KEYS as readonly string[]).includes(k));
  return keys.length > 0 ? { metrics: keys, minOrders, defectTargetBps } : null;
}

// ---- Reading the facts ----

const SUB_SELECT = {
  id: true, orderId: true, status: true, handlingDays: true, shippedAt: true, canceledBy: true,
  order: { select: { paidAt: true, simulated: true } },
  lines: { select: { id: true, type: true, booking: { select: { status: true } }, cases: { select: { id: true, status: true, outcome: true } } } },
  chargebackAllocations: { select: { chargeback: { select: { id: true, reason: true, stripeStatus: true, lateWinAt: true } } } },
} satisfies Prisma.MarketSubOrderSelect;

type SubRow = Prisma.MarketSubOrderGetPayload<{ select: typeof SUB_SELECT }>;

export function toSubFact(r: SubRow): SubFact | null {
  if (!r.order.paidAt) return null;
  const lostIds = r.chargebackAllocations.filter((a) => lostNonFraudChargeback(a.chargeback)).map((a) => a.chargeback.id);
  return {
    id: r.id,
    orderId: r.orderId,
    simulated: r.order.simulated,
    paidAt: r.order.paidAt,
    status: r.status,
    goods: r.lines.every((l) => l.type !== "SERVICE"),
    handlingDays: r.handlingDays,
    shippedAt: r.shippedAt,
    canceledBySeller: sellerCanceled({ status: r.status, goods: r.lines.every((l) => l.type !== "SERVICE"), canceledBy: r.canceledBy, bookingStatuses: r.lines.flatMap((l) => (l.booking ? [l.booking.status] : [])) }),
    // The bank dispute is about the part of the order, so every line in it carries it. Each line still counts once.
    lines: r.lines.map((l) => ({ id: l.id, caseIds: l.cases.filter(caseResolvedForBuyer).map((c) => c.id), chargebackIds: lostIds })),
  };
}

async function loadCaseFacts(sellerId: string, period: Period): Promise<CaseFact[]> {
  const rows = await db.marketCase.findMany({
    where: { sellerId, createdAt: { gte: period.start, lt: period.end } },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, sellerRespondedAt: true, order: { select: { simulated: true } }, messages: { where: { authorRole: "SELLER" }, orderBy: { createdAt: "asc" }, take: 1, select: { createdAt: true } } },
  });
  return rows.map((c) => {
    const said = c.messages[0]?.createdAt ?? null;
    const first = said && c.sellerRespondedAt ? (said < c.sellerRespondedAt ? said : c.sellerRespondedAt) : (said ?? c.sellerRespondedAt);
    return { id: c.id, simulated: c.order.simulated, openedAt: c.createdAt, firstSellerReplyAt: first };
  });
}

/** One seller's card for a period, from the records as they are now. Writes nothing. */
export async function computeScorecard(seller: { id: string; timezone: string }, now: Date, period: Period = rollingPeriod(now, seller.timezone)): Promise<{ period: Period; card: Scorecard }> {
  const rows = await db.marketSubOrder.findMany({
    where: { sellerId: seller.id, order: { paidAt: { gte: period.start, lt: period.end } } },
    orderBy: { id: "asc" },
    select: SUB_SELECT,
  });
  const subs = rows.flatMap((r) => toSubFact(r) ?? []);
  const [cases, rating] = await Promise.all([loadCaseFacts(seller.id, period), loadRating(seller.id, period, pickOrders(subs).simulatedOnly)]);
  return { period, card: buildScorecard({ period, subs, cases, rating }) };
}

// ---- Keeping it ----

/** Replaces the row for this seller and period. Two runs at once leave one row, with whichever finished last. */
export async function saveScorecard(sellerId: string, period: Period, card: Scorecard, computedAt: Date): Promise<void> {
  const data = { ordersCounted: card.ordersCounted, simulatedOnly: card.simulatedOnly, metrics: card.metrics as unknown as Prisma.InputJsonValue, computedAt };
  const where = { sellerId_periodStart_periodEnd: { sellerId, periodStart: period.start, periodEnd: period.end } };
  try {
    await db.marketSellerScorecard.upsert({ where, create: { sellerId, periodStart: period.start, periodEnd: period.end, ...data }, update: data });
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2002") throw err;
    await db.marketSellerScorecard.update({ where, data });
  }
}

export interface RunReport {
  off: boolean;
  computed: number;
  failed: number;
  more: boolean;
}

/**
 * Who a run works on, the longest waiting first: sellers with no scorecard yet, then the oldest one. A seller already done
 * today, on their own calendar, is left out, so a run that ran out of time is finished by the next one.
 */
async function sellersToRun(now: Date, again: boolean): Promise<{ id: string; timezone: string }[]> {
  const [sellers, done] = await Promise.all([
    db.seller.findMany({ where: { status: { not: "DRAFT" } }, orderBy: { id: "asc" }, select: { id: true, timezone: true } }),
    db.marketSellerScorecard.groupBy({ by: ["sellerId"], _max: { computedAt: true } }),
  ]);
  const last = new Map(done.map((d) => [d.sellerId, d._max.computedAt]));
  const at = (id: string) => last.get(id)?.getTime() ?? 0;
  const oldestFirst = sellers.sort((a, b) => at(a.id) - at(b.id));
  const due = oldestFirst.filter((s) => {
    const computedAt = last.get(s.id);
    return !computedAt || localDay(computedAt, s.timezone) !== localDay(now, s.timezone);
  });
  return due.length === 0 && again ? oldestFirst : due;
}

/**
 * Every seller who has started, for the nightly job and "Run now". It stops starting new batches after `budgetMs` and says
 * there is more, so the job can't run past its time limit, and the next run carries on with the rest. When everyone is
 * done for today, "Run now" works them all out again. Does nothing while the scorecard values aren't all set.
 */
export async function runScorecards(opts: { now?: Date; by?: AuditBy | null; budgetMs?: number } = {}): Promise<RunReport> {
  const now = opts.now ?? new Date();
  if (!(await loadScorecardPolicy())) return { off: true, computed: 0, failed: 0, more: false };
  const stopAt = Date.now() + (opts.budgetMs ?? RUN_BUDGET_MS);
  const report: RunReport = { off: false, computed: 0, failed: 0, more: false };
  const sellers = await sellersToRun(now, !!opts.by);
  for (let i = 0; i < sellers.length; i += BATCH) {
    if (i > 0 && Date.now() >= stopAt) {
      report.more = true;
      break;
    }
    for (const seller of sellers.slice(i, i + BATCH)) {
      try {
        const { period, card } = await computeScorecard(seller, now);
        await saveScorecard(seller.id, period, card, now);
        report.computed++;
      } catch (err) {
        report.failed++;
        console.error("[market] scorecard not computed:", seller.id, err instanceof Error ? err.name : "error");
      }
    }
  }
  await marketAudit("market.scorecard.run", { actor: opts.by?.actor ?? "system", ip: opts.by?.ip ?? null, resource: RESOURCE, resourceId: "all", metadata: { computed: report.computed, failed: report.failed, more: report.more } });
  return report;
}

// ---- Reading it back ----

function readCard(row: { periodStart: Date; periodEnd: Date; ordersCounted: number; simulatedOnly: boolean; metrics: unknown }): Scorecard | null {
  const m = row.metrics as Partial<Metrics> | null;
  if (!m || typeof m !== "object" || !m.DEFECT_RATE || !m.LATE_SHIPMENT || !m.RESPONSE_TIME || !m.CANCELLATION || !m.RATING) return null;
  return { periodStart: row.periodStart.toISOString(), periodEnd: row.periodEnd.toISOString(), ordersCounted: row.ordersCounted, simulatedOnly: row.simulatedOnly, metrics: m as Metrics };
}

export interface SellerCard {
  sellerId: string;
  name: string;
  tier: string;
  status: string;
  isTest: boolean;
  timezone: string;
  /** "off" until the scorecard values are set, "none" before the first run, "ready" otherwise. */
  state: "off" | "none" | "ready";
  computedAt: string | null;
  card: ShownCard | null;
}

const SELLER_SELECT = { id: true, displayName: true, tier: true, status: true, isTest: true, timezone: true } as const;
type SellerRow = { id: string; displayName: string; tier: string; status: string; isTest: boolean; timezone: string };

function present(seller: SellerRow, latest: { periodStart: Date; periodEnd: Date; ordersCounted: number; simulatedOnly: boolean; metrics: unknown; computedAt: Date } | null, policy: ScorecardPolicy | null): SellerCard {
  const base = { sellerId: seller.id, name: seller.displayName, tier: seller.tier, status: seller.status, isTest: seller.isTest, timezone: seller.timezone };
  if (!policy) return { ...base, state: "off", computedAt: null, card: null };
  const card = latest ? readCard(latest) : null;
  if (!latest || !card) return { ...base, state: "none", computedAt: null, card: null };
  return { ...base, state: "ready", computedAt: latest.computedAt.toISOString(), card: showCard(card, policy) };
}

const LATEST = { orderBy: { periodEnd: "desc" }, take: 1 } as const;

/** The seller's newest card, for their own page. The seller id comes from the signed-in membership, never from the request. */
export async function loadSellerCard(sellerId: string): Promise<SellerCard | null> {
  const [seller, policy] = await Promise.all([db.seller.findUnique({ where: { id: sellerId }, select: { ...SELLER_SELECT, scorecards: LATEST } }), loadScorecardPolicy()]);
  return seller ? present(seller, seller.scorecards[0] ?? null, policy) : null;
}

export interface InformView {
  count: InformCount;
  level: InformLevel;
  thresholds: { salesCount: number | null; grossCents: number | null };
}

async function loadInform(sellerId: string, timezone: string, now: Date): Promise<InformView> {
  const period = yearPeriod(now, timezone);
  const [salesCount, grossCents] = await Promise.all([getPolicyNumber("inform.salesCount"), getPolicyNumber("inform.grossCents")]);
  const rows = await db.marketSubOrder.findMany({
    where: { sellerId, status: { notIn: ["CANCELED", "REFUNDED"] }, order: { simulated: false, paidAt: { gte: period.start, lt: period.end } }, lines: { some: { type: "GOODS_PHYSICAL" } } },
    select: { status: true, order: { select: { paidAt: true, simulated: true } }, lines: { where: { type: "GOODS_PHYSICAL" }, select: { grossCents: true } } },
  });
  const facts: InformFact[] = rows.flatMap((r) => (r.order.paidAt ? [{ paidAt: r.order.paidAt, simulated: r.order.simulated, status: r.status, physicalLines: r.lines.length, physicalGrossCents: r.lines.reduce((n, l) => n + l.grossCents, 0) }] : []));
  const count = informCount(facts, period);
  return { count, level: informLevel(count, { salesCount, grossCents }), thresholds: { salesCount, grossCents } };
}

export interface AdminCardList {
  policyOn: boolean;
  rows: (SellerCard & { inform: InformView })[];
  total: number;
  page: number;
  pages: number;
}

/** Every seller who has started, with their newest card, for admins. */
export async function loadAdminCards(page: number, now: Date = new Date()): Promise<AdminCardList> {
  const where = { status: { not: "DRAFT" as const } };
  const [policy, total] = await Promise.all([loadScorecardPolicy(), db.seller.count({ where })]);
  const sellers = await db.seller.findMany({ where, orderBy: [{ displayName: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE, select: { ...SELLER_SELECT, scorecards: LATEST } });
  const rows = await Promise.all(sellers.map(async (s) => ({ ...present(s, s.scorecards[0] ?? null, policy), inform: await loadInform(s.id, s.timezone, now) })));
  return { policyOn: policy !== null, rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

export type AdminCard = SellerCard & { inform: InformView; policyOn: boolean };

/** One seller, for admins. Null when there is no such seller. */
export async function loadAdminCard(sellerId: string, now: Date = new Date()): Promise<AdminCard | null> {
  const card = await loadSellerCard(sellerId);
  if (!card) return null;
  return { ...card, policyOn: card.state !== "off", inform: await loadInform(sellerId, card.timezone, now) };
}
