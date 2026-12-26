// The history of comparing the ledger with Stripe. Every try is a row, whoever started it and however it
// ended, so a check that failed can never look like one that found nothing.
import type { MarketReconcileRun, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { marketEnv } from "./flags";
import { environmentName } from "./flags-core";
import { problemCount, type LedgerReconciliation, type ReconcileSection } from "./reconcile";

export const DAY_MS = 86_400_000;
/** How many of each kind of problem a saved report keeps. The counts are always complete. */
const MAX_SAVED_ROWS = 100;

export interface Day {
  from: Date;
  to: Date;
  day: string;
}

const dayAt = (ms: number): Day => ({ from: new Date(ms), to: new Date(ms + DAY_MS), day: new Date(ms).toISOString().slice(0, 10) });

/** A UTC day, counted back from this one. */
export const dayBack = (now: Date, back: number): Day => dayAt(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back));
export const yesterdayOf = (now: Date): Day => dayBack(now, 1);

/** Null when it isn't a date. */
export function parseDay(text: string): Day | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) || dayAt(ms).day !== text ? null : dayAt(ms);
}

/** The day a range covers, when it's exactly one whole UTC day that was over at `now`. */
export function wholeDay(from: Date, to: Date, now: Date): string | null {
  return from.getTime() % DAY_MS === 0 && to.getTime() - from.getTime() === DAY_MS && to <= now ? dayAt(from.getTime()).day : null;
}

export const environmentNow = (): string => environmentName(marketEnv());

const trimSection = (s: ReconcileSection): ReconcileSection => ({
  matched: s.matched, totalVarianceCents: s.totalVarianceCents,
  variances: s.variances.slice(0, MAX_SAVED_ROWS), unbalanced: s.unbalanced.slice(0, MAX_SAVED_ROWS), unconfirmed: s.unconfirmed.slice(0, MAX_SAVED_ROWS),
});

export interface RunInput {
  /** When the check started, before it read anything. It decides which run of a day is the latest. */
  startedAt: Date;
  from: Date;
  to: Date;
  /** Only for one whole day that's over. */
  day: string | null;
  /** Null when there's no result. */
  report: LedgerReconciliation | null;
  failure: string | null;
  stripeSimulated: boolean;
  automatic: boolean;
  alerted?: boolean;
  alertedIncomplete?: boolean;
  by: AuditBy | "system";
}

/** Saves one try and its audit entry together. */
export async function saveRun(tx: Prisma.TransactionClient, a: RunInput): Promise<MarketReconcileRun> {
  const r = a.report;
  const counts = r
    ? {
        matched: r.matched, varianceCount: r.variances.length, totalVarianceCents: r.totalVarianceCents, unbalancedCount: r.unbalanced.length, unconfirmedCount: r.unconfirmed.length,
        testProblemCount: problemCount(r.test), unchecked: r.unchecked, simulatedSkipped: r.simulatedSkipped,
      }
    : {};
  const state = { failed: !r, incomplete: !r || r.incomplete, stripeSimulated: a.stripeSimulated, automatic: a.automatic, alerted: a.alerted ?? false, alertedIncomplete: a.alertedIncomplete ?? false };
  const run = await tx.marketReconcileRun.create({
    data: {
      environment: environmentNow(), ranAt: a.startedAt, day: a.day, from: a.from, to: a.to, ...state, ...counts, failure: r ? null : a.failure ?? "unknown",
      report: r ? ({ ...r, ...trimSection(r), test: trimSection(r.test) } as unknown as Prisma.InputJsonValue) : undefined,
      ranBy: a.by === "system" ? "system" : a.by.actor.id ?? "unknown",
    },
  });
  await marketAuditTx(tx, "market.reconcile.run", {
    ...(a.by === "system" ? { actor: "system" as const } : a.by), resource: "MarketReconcileRun", resourceId: run.id,
    metadata: { from: a.from.toISOString(), to: a.to.toISOString(), day: a.day, ...state, ...counts, ...(r ? {} : { failure: run.failure }) },
  });
  return run;
}

export type RunRow = Omit<MarketReconcileRun, "report">;
const ROW = {
  select: {
    id: true, seq: true, environment: true, day: true, from: true, to: true, automatic: true, failed: true, failure: true, incomplete: true, stripeSimulated: true, matched: true, varianceCount: true,
    totalVarianceCents: true, unbalancedCount: true, unconfirmedCount: true, testProblemCount: true, unchecked: true, simulatedSkipped: true, alerted: true, alertedIncomplete: true, ranBy: true, ranAt: true,
  },
} as const;

/** Every single-day run of the last months on one site. Enough for the longest test period that can be set. */
export const loadDayRuns = (environment: string, now: Date): Promise<RunRow[]> =>
  db.marketReconcileRun.findMany({ where: { environment, day: { not: null, gte: dayBack(now, 200).day, lte: yesterdayOf(now).day } }, ...ROW });

const NEWEST: Prisma.MarketReconcileRunOrderByWithRelationInput[] = [{ ranAt: "desc" }, { seq: "desc" }];
export const lastRun = (): Promise<RunRow | null> => db.marketReconcileRun.findFirst({ where: { environment: environmentNow() }, orderBy: NEWEST, ...ROW });

export const RUNS_PAGE = 30;
export async function listRuns(page: number): Promise<{ runs: (RunRow & { ranByName: string | null })[]; total: number; page: number; pageSize: number }> {
  const where = { environment: environmentNow() };
  const [total, runs] = await Promise.all([
    db.marketReconcileRun.count({ where }),
    db.marketReconcileRun.findMany({ where, orderBy: NEWEST, skip: (page - 1) * RUNS_PAGE, take: RUNS_PAGE, ...ROW }),
  ]);
  const people = await db.user.findMany({ where: { id: { in: [...new Set(runs.map((r) => r.ranBy))] } }, select: { id: true, name: true, email: true } });
  const who = new Map(people.map((p) => [p.id, p.name ?? p.email]));
  return { runs: runs.map((r) => ({ ...r, ranByName: who.get(r.ranBy) ?? null })), total, page, pageSize: RUNS_PAGE };
}
