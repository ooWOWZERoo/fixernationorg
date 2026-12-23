// Daily summaries. One row per reporting day, built from the visit records
// while they still exist, so last-year comparisons work after the visits
// behind them have been deleted. Safe to run any number of times: each day is
// recomputed from scratch and written with an upsert.

import { dayStartUtc, addDays, localDate } from "./ranges";
import type { AnalyticsConfig } from "./config";
import type { RawDb } from "./store";

export const SUMMARY_RETENTION_DAYS = 760; // about 25 months

export async function summarizeDay(db: RawDb, ymd: string, tz: string, now: Date = new Date()): Promise<void> {
  const start = dayStartUtc(ymd, tz);
  const end = dayStartUtc(addDays(ymd, 1), tz);
  await db.$executeRaw`
    INSERT INTO "AnalyticsDailySummary"
      ("date", "timezone", "sessions", "visitors", "newVisitors", "returningVisitors", "pageViews",
       "engagedSessions", "engagedMs", "durationMs", "signedInSessions", "computedAt")
    SELECT ${ymd}::date, ${tz},
           count(*)::int,
           count(DISTINCT "visitorId")::int,
           count(DISTINCT "visitorId") FILTER (WHERE "isNewVisitor")::int,
           (count(DISTINCT "visitorId") - count(DISTINCT "visitorId") FILTER (WHERE "isNewVisitor"))::int,
           coalesce(sum("pageCount"), 0)::int,
           count(*) FILTER (WHERE "engagedMs" >= 10000 OR "pageCount" >= 2)::int,
           coalesce(sum("engagedMs"), 0)::bigint,
           coalesce(sum(extract(epoch FROM ("lastActivityAt" - "startedAt")) * 1000), 0)::bigint,
           count(*) FILTER (WHERE "authState" <> 'guest')::int,
           ${now}::timestamp
      FROM "AnalyticsSession"
     WHERE "startedAt" >= ${start}::timestamp AND "startedAt" < ${end}::timestamp
    ON CONFLICT ("date") DO UPDATE SET
      "timezone" = EXCLUDED."timezone", "sessions" = EXCLUDED."sessions", "visitors" = EXCLUDED."visitors",
      "newVisitors" = EXCLUDED."newVisitors", "returningVisitors" = EXCLUDED."returningVisitors",
      "pageViews" = EXCLUDED."pageViews", "engagedSessions" = EXCLUDED."engagedSessions",
      "engagedMs" = EXCLUDED."engagedMs", "durationMs" = EXCLUDED."durationMs",
      "signedInSessions" = EXCLUDED."signedInSessions", "computedAt" = EXCLUDED."computedAt"`;
}

export interface RollupResult {
  days: number;
  firstDay: string | null;
  timedOut: boolean;
}

/**
 * Brings the summary table up to date: today and yesterday every run (late
 * activity changes them), plus any day since the first visit that has no row
 * or was built in a different timezone, oldest first, within the time budget.
 * Days with no data collection yet are never written, so "no data" is never
 * shown as a zero.
 */
export async function runRollup(db: RawDb, config: AnalyticsConfig, now: Date = new Date(), budgetMs = 20_000): Promise<RollupResult> {
  const started = Date.now();
  const tz = config.reportingTimezone;
  const first = await db.$queryRaw<{ t: Date | null }[]>`SELECT min("startedAt") AS t FROM "AnalyticsSession"`;
  if (!first[0]?.t) return { days: 0, firstDay: null, timedOut: false };

  const today = localDate(now, tz);
  // Sessions older than the retention window are gone, so older days cannot be rebuilt.
  const floor = localDate(new Date(now.getTime() - config.sessionRetentionDays * 86_400_000), tz);
  let firstDay = localDate(new Date(first[0].t), tz);
  if (firstDay < floor) firstDay = floor;

  const have = await db.$queryRaw<{ d: string; timezone: string }[]>`
    SELECT to_char("date", 'YYYY-MM-DD') AS d, "timezone" FROM "AnalyticsDailySummary" WHERE "date" >= ${firstDay}::date`;
  const current = new Set(have.filter((h) => h.timezone === tz).map((h) => h.d));

  const todo: string[] = [];
  for (let d = firstDay; d <= today; d = addDays(d, 1)) if (!current.has(d)) todo.push(d);
  for (const d of [addDays(today, -1), today]) if (d >= firstDay && !todo.includes(d)) todo.push(d);

  let done = 0;
  for (const d of todo) {
    if (Date.now() - started > budgetMs) return { days: done, firstDay, timedOut: true };
    await summarizeDay(db, d, tz, now);
    done += 1;
  }
  return { days: done, firstDay, timedOut: false };
}

export async function purgeOldSummaries(db: RawDb, now: Date = new Date()): Promise<number> {
  const cut = new Date(now.getTime() - SUMMARY_RETENTION_DAYS * 86_400_000);
  return Number(await db.$executeRaw`DELETE FROM "AnalyticsDailySummary" WHERE "date" < ${cut}::date`);
}
