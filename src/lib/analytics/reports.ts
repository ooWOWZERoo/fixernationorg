// Report queries for Fixer Nation Insights (Phase 2). Everything here is read
// only and every query is bounded by a date range and a row limit.
//
// Where numbers come from:
//  - Visits, visitors and page counts come from AnalyticsSession, one row per
//    visit, kept about 13 months. Filters apply here.
//  - Page, click and speed detail comes from AnalyticsEvent, kept 90 days by
//    default. Ranges older than that say so instead of showing zeros.
//  - Ranges older than the visit records fall back to AnalyticsDailySummary
//    (daily totals, kept about 25 months, no filters).
//  - Registrations, newsletter signups and memberships come straight from the
//    existing member, contact and membership tables, so they reconcile with the
//    rest of the admin.
//
// Zero and "not available" are different things: a day before collection began,
// a range older than the records we keep, or a filter we cannot apply returns
// state "unavailable", never 0.

import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import type { AnalyticsConfig } from "./config";
import type { ReportFilters } from "./filters";
import { addDays, dayCount, eachDay, localDate, rangeBounds, type LocalRange } from "./ranges";
import type { RawDb } from "./store";

export type Db = RawDb;
export type MetricState = "ok" | "zero" | "unavailable";

export interface Metric {
  value: number | null;
  state: MetricState;
}

export const unavailable = (): Metric => ({ value: null, state: "unavailable" });
export const metric = (v: number): Metric => ({ value: v, state: v === 0 ? "zero" : "ok" });
export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

// ── Coverage ────────────────────────────────────────────────────────────────

export interface Coverage {
  /** First local day with any collected visit, or null if none yet. */
  startDay: string | null;
  /** Oldest local day the detailed visit records still reach. */
  sessionFloor: string;
  /** Oldest local day the detailed events still reach. */
  eventFloor: string;
}

export async function loadCoverage(db: Db, config: AnalyticsConfig, now: Date): Promise<Coverage> {
  const tz = config.reportingTimezone;
  const [s, d] = await Promise.all([
    db.$queryRaw<{ t: Date | null }[]>`SELECT min("startedAt") AS t FROM "AnalyticsSession"`,
    db.$queryRaw<{ d: string | null }[]>`SELECT to_char(min("date"), 'YYYY-MM-DD') AS d FROM "AnalyticsDailySummary"`,
  ]);
  const candidates: string[] = [];
  if (s[0]?.t) candidates.push(localDate(new Date(s[0].t), tz));
  if (d[0]?.d) candidates.push(d[0].d);
  return {
    startDay: candidates.length ? candidates.sort()[0] : null,
    sessionFloor: localDate(new Date(now.getTime() - config.sessionRetentionDays * 86_400_000), tz),
    eventFloor: localDate(new Date(now.getTime() - config.eventRetentionDays * 86_400_000), tz),
  };
}

export type Availability = "full" | "partial" | "none";

export interface RangeInfo {
  availability: Availability;
  /** "live" reads visit records, "summary" reads daily totals, "none" has nothing to read. */
  source: "live" | "summary" | "none";
  note: string | null;
}

export function rangeInfo(range: LocalRange, cov: Coverage, hasFilters: boolean): RangeInfo {
  if (!cov.startDay) return { availability: "none", source: "none", note: "No visits have been collected yet." };
  if (range.to < cov.startDay) return { availability: "none", source: "none", note: `Collection began on ${cov.startDay}, after this period.` };
  const availability: Availability = range.from < cov.startDay ? "partial" : "full";
  const partialNote = availability === "partial" ? `Collection began on ${cov.startDay}, so days before that have no data.` : null;
  if (range.from >= cov.sessionFloor) return { availability, source: "live", note: partialNote };
  if (hasFilters) return { availability: "none", source: "none", note: "This period is older than the detailed visit records, and filters cannot be applied to daily totals." };
  return { availability, source: "summary", note: "Older than the detailed visit records, so this shows daily totals only." };
}

// ── Filters to SQL ──────────────────────────────────────────────────────────

export function sessionConds(f: ReportFilters): Prisma.Sql[] {
  const c: Prisma.Sql[] = [];
  if (f.channel) c.push(Prisma.sql`s."channel" = ${f.channel}`);
  if (f.device) c.push(Prisma.sql`s."deviceCategory" = ${f.device}`);
  if (f.country) c.push(Prisma.sql`s."country" = ${f.country}`);
  if (f.region) c.push(Prisma.sql`s."region" = ${f.region}`);
  if (f.visitor === "new") c.push(Prisma.sql`s."isNewVisitor" = true`);
  if (f.visitor === "returning") c.push(Prisma.sql`s."isNewVisitor" = false`);
  if (f.auth) c.push(Prisma.sql`s."authState" = ${f.auth}`);
  if (f.landing) c.push(Prisma.sql`s."landingPath" = ${f.landing}`);
  if (f.campaign) c.push(Prisma.sql`s."campaign" = ${f.campaign}`);
  if (f.source) c.push(Prisma.sql`s."source" = ${f.source}`);
  return c;
}

export const andAll = (conds: Prisma.Sql[]): Prisma.Sql => (conds.length ? Prisma.sql`AND ${Prisma.join(conds, " AND ")}` : Prisma.empty);

export const iso = (d: Date) => d.toISOString().slice(0, 23).replace("T", " ");

// ── Totals ──────────────────────────────────────────────────────────────────

export interface Totals {
  sessions: number;
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  pageViews: number;
  engagedSessions: number;
  engagedMs: number;
  durationMs: number;
  signedInSessions: number;
  /** True when visitors were added up day by day, so a repeat visitor can count twice. */
  visitorsApproximate: boolean;
}

async function liveTotals(db: Db, range: LocalRange, tz: string, f: ReportFilters): Promise<Totals> {
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT count(*)::int AS sessions,
           count(DISTINCT s."visitorId")::int AS visitors,
           count(DISTINCT s."visitorId") FILTER (WHERE s."isNewVisitor")::int AS "newVisitors",
           coalesce(sum(s."pageCount"), 0)::int AS "pageViews",
           count(*) FILTER (WHERE s."engagedMs" >= 10000 OR s."pageCount" >= 2)::int AS "engagedSessions",
           coalesce(sum(s."engagedMs"), 0)::bigint AS "engagedMs",
           coalesce(sum(extract(epoch FROM (s."lastActivityAt" - s."startedAt")) * 1000), 0)::bigint AS "durationMs",
           count(*) FILTER (WHERE s."authState" <> 'guest')::int AS "signedInSessions"
      FROM "AnalyticsSession" s
     WHERE s."startedAt" >= ${iso(start)}::timestamp AND s."startedAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))}`);
  const r = rows[0] ?? {};
  const visitors = num(r.visitors);
  const newVisitors = num(r.newVisitors);
  return {
    sessions: num(r.sessions), visitors, newVisitors, returningVisitors: visitors - newVisitors,
    pageViews: num(r.pageViews), engagedSessions: num(r.engagedSessions), engagedMs: num(r.engagedMs),
    durationMs: num(r.durationMs), signedInSessions: num(r.signedInSessions), visitorsApproximate: false,
  };
}

async function summaryTotals(db: Db, range: LocalRange, tz: string): Promise<Totals> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT coalesce(sum("sessions"), 0)::int AS sessions, coalesce(sum("visitors"), 0)::int AS visitors,
           coalesce(sum("newVisitors"), 0)::int AS "newVisitors", coalesce(sum("returningVisitors"), 0)::int AS "returningVisitors",
           coalesce(sum("pageViews"), 0)::int AS "pageViews", coalesce(sum("engagedSessions"), 0)::int AS "engagedSessions",
           coalesce(sum("engagedMs"), 0)::bigint AS "engagedMs", coalesce(sum("durationMs"), 0)::bigint AS "durationMs",
           coalesce(sum("signedInSessions"), 0)::int AS "signedInSessions", count(*)::int AS days
      FROM "AnalyticsDailySummary"
     WHERE "date" >= ${range.from}::date AND "date" <= ${range.to}::date AND "timezone" = ${tz}`);
  const r = rows[0] ?? {};
  return {
    sessions: num(r.sessions), visitors: num(r.visitors), newVisitors: num(r.newVisitors), returningVisitors: num(r.returningVisitors),
    pageViews: num(r.pageViews), engagedSessions: num(r.engagedSessions), engagedMs: num(r.engagedMs),
    durationMs: num(r.durationMs), signedInSessions: num(r.signedInSessions), visitorsApproximate: true,
  };
}

export async function totalsFor(db: Db, range: LocalRange, tz: string, f: ReportFilters, info: RangeInfo): Promise<Totals | null> {
  if (info.source === "live") return liveTotals(db, range, tz, f);
  if (info.source === "summary") return summaryTotals(db, range, tz);
  return null;
}

// ── Overview ────────────────────────────────────────────────────────────────

export type KpiKey =
  | "visitors" | "newVisitors" | "returningVisitors" | "sessions" | "pageViews" | "pagesPerSession"
  | "avgSessionSeconds" | "avgEngagementSeconds" | "engagedRate" | "bounceRate"
  | "registrations" | "newsletter" | "newMemberships" | "conversionRate";

export interface Kpi {
  current: Metric;
  previous: Metric | null;
  /** Percent change, or null when either side is not a real number or the base is zero. */
  changePct: number | null;
  changeAbs: number | null;
}

function derive(t: Totals | null): Record<Exclude<KpiKey, "registrations" | "newsletter" | "newMemberships" | "conversionRate">, Metric> {
  if (!t) {
    const u = unavailable();
    return { visitors: u, newVisitors: u, returningVisitors: u, sessions: u, pageViews: u, pagesPerSession: u, avgSessionSeconds: u, avgEngagementSeconds: u, engagedRate: u, bounceRate: u };
  }
  const per = (n: number, d: number): Metric => (d === 0 ? unavailable() : metric(n / d));
  return {
    visitors: metric(t.visitors), newVisitors: metric(t.newVisitors), returningVisitors: metric(t.returningVisitors),
    sessions: metric(t.sessions), pageViews: metric(t.pageViews),
    pagesPerSession: per(t.pageViews, t.sessions),
    avgSessionSeconds: per(t.durationMs / 1000, t.sessions),
    avgEngagementSeconds: per(t.engagedMs / 1000, t.sessions),
    engagedRate: per(t.engagedSessions, t.sessions),
    bounceRate: t.sessions === 0 ? unavailable() : metric(1 - t.engagedSessions / t.sessions),
  };
}

function kpi(current: Metric, previous: Metric | null): Kpi {
  const both = previous && current.value !== null && previous.value !== null;
  const abs = both ? (current.value as number) - (previous!.value as number) : null;
  const pct = both && (previous!.value as number) !== 0 ? (abs! / (previous!.value as number)) * 100 : null;
  return { current, previous, changeAbs: abs, changePct: pct };
}

/** Counts from the existing member and contact tables. Test accounts are left out, as in collection. */
export interface BusinessCounts {
  registrations: number;
  newsletter: number;
  newMemberships: number;
}

export const NOT_TEST_EMAIL = (col: string) => Prisma.sql`${Prisma.raw(col)} NOT LIKE '%@fixernation-preview.test' AND ${Prisma.raw(col)} !~* '^qa-[^@]+@fixernation\\.org$'`;

export async function businessCounts(db: Db, range: LocalRange, tz: string): Promise<BusinessCounts> {
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const [reg, news, mem] = await Promise.all([
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "User" u
       WHERE u."createdAt" >= ${a}::timestamp AND u."createdAt" < ${b}::timestamp AND ${NOT_TEST_EMAIL('u."email"')}`),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "ContactConsent" cc JOIN "Contact" c ON c."id" = cc."contactId"
       WHERE cc."topic"::text = 'NEWSLETTERS' AND cc."optedIn" = true
         AND coalesce(cc."optedInAt", cc."createdAt") >= ${a}::timestamp AND coalesce(cc."optedInAt", cc."createdAt") < ${b}::timestamp
         AND ${NOT_TEST_EMAIL('c."email"')}`),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "UserMembership" m JOIN "User" u ON u."id" = m."userId"
       WHERE m."createdAt" >= ${a}::timestamp AND m."createdAt" < ${b}::timestamp
         AND m."source"::text = 'STRIPE' AND m."status"::text <> 'INCOMPLETE' AND ${NOT_TEST_EMAIL('u."email"')}`),
  ]);
  return { registrations: num(reg[0]?.n), newsletter: num(news[0]?.n), newMemberships: num(mem[0]?.n) };
}

export interface SeriesPoint {
  day: string;
  /** null for a day collection had not started, so the chart shows a gap rather than 0. */
  sessions: number | null;
  visitors: number | null;
  pageViews: number | null;
  engagedSessions: number | null;
}

async function liveSeries(db: Db, range: LocalRange, tz: string, f: ReportFilters): Promise<Map<string, SeriesPoint>> {
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT to_char((s."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day,
           count(*)::int AS sessions, count(DISTINCT s."visitorId")::int AS visitors,
           coalesce(sum(s."pageCount"), 0)::int AS "pageViews",
           count(*) FILTER (WHERE s."engagedMs" >= 10000 OR s."pageCount" >= 2)::int AS "engagedSessions"
      FROM "AnalyticsSession" s
     WHERE s."startedAt" >= ${iso(start)}::timestamp AND s."startedAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))}
     GROUP BY 1`);
  return new Map(rows.map((r) => [String(r.day), { day: String(r.day), sessions: num(r.sessions), visitors: num(r.visitors), pageViews: num(r.pageViews), engagedSessions: num(r.engagedSessions) }]));
}

async function summarySeries(db: Db, range: LocalRange, tz: string): Promise<Map<string, SeriesPoint>> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT to_char("date", 'YYYY-MM-DD') AS day, "sessions", "visitors", "pageViews", "engagedSessions"
      FROM "AnalyticsDailySummary" WHERE "date" >= ${range.from}::date AND "date" <= ${range.to}::date AND "timezone" = ${tz}`);
  return new Map(rows.map((r) => [String(r.day), { day: String(r.day), sessions: num(r.sessions), visitors: num(r.visitors), pageViews: num(r.pageViews), engagedSessions: num(r.engagedSessions) }]));
}

export async function seriesFor(db: Db, range: LocalRange, tz: string, f: ReportFilters, info: RangeInfo, cov: Coverage): Promise<SeriesPoint[]> {
  const days = eachDay(range);
  if (info.source === "none") return days.map((day) => ({ day, sessions: null, visitors: null, pageViews: null, engagedSessions: null }));
  const found = info.source === "live" ? await liveSeries(db, range, tz, f) : await summarySeries(db, range, tz);
  return days.map((day) => {
    const hit = found.get(day);
    if (hit) return hit;
    // A day inside the collected period with no visits is a real zero. A day before collection is not.
    if (cov.startDay && day >= cov.startDay) return { day, sessions: 0, visitors: 0, pageViews: 0, engagedSessions: 0 };
    return { day, sessions: null, visitors: null, pageViews: null, engagedSessions: null };
  });
}

export interface OverviewReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  info: RangeInfo;
  compareInfo: RangeInfo | null;
  filtersApplied: boolean;
  kpis: Record<KpiKey, Kpi>;
  series: SeriesPoint[];
  compareSeries: SeriesPoint[] | null;
  notes: string[];
}

export async function overviewReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, f: ReportFilters, now: Date,
): Promise<OverviewReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const info = rangeInfo(range, cov, filtersApplied);
  const cInfo = compareRange ? rangeInfo(compareRange, cov, filtersApplied) : null;

  const [cur, prev, series, cSeries, bizCur, bizPrev] = await Promise.all([
    totalsFor(db, range, tz, f, info),
    compareRange && cInfo ? totalsFor(db, compareRange, tz, f, cInfo) : Promise.resolve(null),
    seriesFor(db, range, tz, f, info, cov),
    compareRange && cInfo ? seriesFor(db, compareRange, tz, f, cInfo, cov) : Promise.resolve(null),
    filtersApplied ? Promise.resolve(null) : businessCounts(db, range, tz),
    !filtersApplied && compareRange ? businessCounts(db, compareRange, tz) : Promise.resolve(null),
  ]);

  const c = derive(cur);
  const p = compareRange ? derive(prev) : null;
  const biz = (v: number | undefined, covered: boolean): Metric => (v === undefined || !covered ? unavailable() : metric(v));
  // Business counts exist in their own tables regardless of when collection began.
  const bC = bizCur;
  const bP = bizPrev;
  const rate = (n: number | undefined, t: Totals | null): Metric => (n === undefined || !t || t.visitors === 0 ? unavailable() : metric((n / t.visitors) * 100));

  const kpis = {} as Record<KpiKey, Kpi>;
  for (const k of Object.keys(c) as (keyof typeof c)[]) kpis[k] = kpi(c[k], p ? p[k] : null);
  kpis.registrations = kpi(biz(bC?.registrations, true), compareRange ? biz(bP?.registrations, true) : null);
  kpis.newsletter = kpi(biz(bC?.newsletter, true), compareRange ? biz(bP?.newsletter, true) : null);
  kpis.newMemberships = kpi(biz(bC?.newMemberships, true), compareRange ? biz(bP?.newMemberships, true) : null);
  kpis.conversionRate = kpi(rate(bC?.newMemberships, cur), compareRange ? rate(bP?.newMemberships, prev) : null);

  const notes: string[] = [];
  if (info.note) notes.push(info.note);
  if (cInfo?.note && compareRange) notes.push(`Comparison period: ${cInfo.note}`);
  if (filtersApplied) notes.push("Registrations, newsletter signups and memberships are not filtered by visit details, so they are not shown while a filter is on.");
  if (cur?.visitorsApproximate) notes.push("Unique visitors for this older period add up each day, so a returning visitor can be counted more than once.");
  return { range, compareRange, timezone: tz, info, compareInfo: cInfo, filtersApplied, kpis, series, compareSeries: cSeries, notes };
}

// ── Breakdowns (acquisition and audience) ───────────────────────────────────

/** Only these expressions can be grouped by. They are constants, never user text. */
export const DIMENSIONS = {
  channel: Prisma.raw(`s."channel"`),
  sourceMedium: Prisma.raw(`nullif(concat_ws(' / ', s."source", s."medium"), '')`),
  source: Prisma.raw(`s."source"`),
  campaign: Prisma.raw(`s."campaign"`),
  referrer: Prisma.raw(`s."referrerHost"`),
  landing: Prisma.raw(`s."landingPath"`),
  affiliate: Prisma.raw(`s."refCode"`),
  promo: Prisma.raw(`s."promoCode"`),
  country: Prisma.raw(`s."country"`),
  region: Prisma.raw(`s."region"`),
  device: Prisma.raw(`s."deviceCategory"`),
  browser: Prisma.raw(`s."browser"`),
  os: Prisma.raw(`s."os"`),
  screen: Prisma.raw(`s."screenSize"`),
  language: Prisma.raw(`s."language"`),
  auth: Prisma.raw(`s."authState"`),
  visitorType: Prisma.raw(`CASE WHEN s."isNewVisitor" THEN 'new' ELSE 'returning' END`),
} as const;
export type DimensionKey = keyof typeof DIMENSIONS;

export interface BreakdownRow {
  key: string | null;
  sessions: number;
  visitors: number;
  newVisitors: number;
  pageViews: number;
  engagedSessions: number;
  engagedMs: number;
  /** Sessions in the comparison period, when asked for. */
  previousSessions?: number | null;
}

export async function breakdown(
  db: Db, dim: DimensionKey, range: LocalRange, tz: string, f: ReportFilters, limit = 500, extra: Prisma.Sql = Prisma.empty,
): Promise<BreakdownRow[]> {
  const { start, end } = rangeBounds(range, tz);
  const expr = DIMENSIONS[dim];
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT (${expr})::text AS key, count(*)::int AS sessions, count(DISTINCT s."visitorId")::int AS visitors,
           count(DISTINCT s."visitorId") FILTER (WHERE s."isNewVisitor")::int AS "newVisitors",
           coalesce(sum(s."pageCount"), 0)::int AS "pageViews",
           count(*) FILTER (WHERE s."engagedMs" >= 10000 OR s."pageCount" >= 2)::int AS "engagedSessions",
           coalesce(sum(s."engagedMs"), 0)::bigint AS "engagedMs"
      FROM "AnalyticsSession" s
     WHERE s."startedAt" >= ${iso(start)}::timestamp AND s."startedAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))} ${extra}
     GROUP BY 1 ORDER BY sessions DESC, key NULLS LAST LIMIT ${limit}`);
  return rows.map((r) => ({
    key: r.key === null || r.key === undefined ? null : String(r.key),
    sessions: num(r.sessions), visitors: num(r.visitors), newVisitors: num(r.newVisitors), pageViews: num(r.pageViews),
    engagedSessions: num(r.engagedSessions), engagedMs: num(r.engagedMs),
  }));
}

/** Rows with fewer sessions than `min` are folded into one "Other" row, so tiny places are never shown alone. */
export function foldSmall(rows: BreakdownRow[], min: number): { rows: BreakdownRow[]; folded: number } {
  const keep = rows.filter((r) => r.key !== null && r.sessions >= min);
  const small = rows.filter((r) => r.key !== null && r.sessions < min);
  const unknown = rows.filter((r) => r.key === null);
  const merge = (list: BreakdownRow[], key: string | null): BreakdownRow | null =>
    list.length === 0 ? null : {
      key, sessions: sum(list, "sessions"), visitors: sum(list, "visitors"), newVisitors: sum(list, "newVisitors"),
      pageViews: sum(list, "pageViews"), engagedSessions: sum(list, "engagedSessions"), engagedMs: sum(list, "engagedMs"),
    };
  const other = merge(small, "Other");
  const notSet = merge(unknown, null);
  return { rows: [...keep, ...(other ? [other] : []), ...(notSet ? [notSet] : [])], folded: small.length };
}

function sum(list: BreakdownRow[], k: "sessions" | "visitors" | "newVisitors" | "pageViews" | "engagedSessions" | "engagedMs"): number {
  return list.reduce((n, r) => n + r[k], 0);
}

async function withPrevious(
  db: Db, dim: DimensionKey, range: LocalRange, compareRange: LocalRange | null, tz: string, f: ReportFilters,
  info: RangeInfo, cInfo: RangeInfo | null, extra: Prisma.Sql = Prisma.empty,
): Promise<BreakdownRow[] | null> {
  if (info.source !== "live") return null;
  const cur = await breakdown(db, dim, range, tz, f, 500, extra);
  if (compareRange && cInfo?.source === "live") {
    const prev = await breakdown(db, dim, compareRange, tz, f, 2000, extra);
    const m = new Map(prev.map((r) => [r.key, r.sessions]));
    for (const r of cur) r.previousSessions = m.get(r.key) ?? 0;
  } else if (compareRange) {
    for (const r of cur) r.previousSessions = null;
  }
  return cur;
}

export interface AcquisitionReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  info: RangeInfo;
  compareInfo: RangeInfo | null;
  /** Last touch: how each visit began. */
  channels: BreakdownRow[] | null;
  sources: BreakdownRow[] | null;
  campaigns: BreakdownRow[] | null;
  referrers: BreakdownRow[] | null;
  landingPages: BreakdownRow[] | null;
  affiliates: BreakdownRow[] | null;
  promos: BreakdownRow[] | null;
  /** First touch: how each new visitor first found the site, whichever visit that was. */
  firstTouchChannels: { key: string | null; visitors: number }[] | null;
  firstTouchSources: { key: string | null; visitors: number }[] | null;
  notes: string[];
}

async function firstTouch(db: Db, col: "firstChannel" | "firstSource" | "firstCampaign", range: LocalRange, tz: string): Promise<{ key: string | null; visitors: number }[]> {
  const { start, end } = rangeBounds(range, tz);
  const c = Prisma.raw(`v."${col}"`);
  const rows = await db.$queryRaw<{ key: string | null; visitors: number }[]>(Prisma.sql`
    SELECT ${c}::text AS key, count(*)::int AS visitors FROM "AnalyticsVisitor" v
     WHERE v."firstSeenAt" >= ${iso(start)}::timestamp AND v."firstSeenAt" < ${iso(end)}::timestamp
     GROUP BY 1 ORDER BY visitors DESC, key NULLS LAST LIMIT 200`);
  return rows.map((r) => ({ key: r.key, visitors: num(r.visitors) }));
}

export async function acquisitionReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, f: ReportFilters, now: Date,
): Promise<AcquisitionReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const info = rangeInfo(range, cov, filtersApplied);
  const cInfo = compareRange ? rangeInfo(compareRange, cov, filtersApplied) : null;
  const ctx = [db, range, compareRange, tz, f, info, cInfo] as const;
  const [channels, sources, campaigns, referrers, landingPages, affiliates, promos] = await Promise.all([
    withPrevious(ctx[0], "channel", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6]),
    withPrevious(ctx[0], "sourceMedium", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6]),
    withPrevious(ctx[0], "campaign", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6], Prisma.sql`AND s."campaign" IS NOT NULL`),
    withPrevious(ctx[0], "referrer", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6], Prisma.sql`AND s."referrerHost" IS NOT NULL`),
    withPrevious(ctx[0], "landing", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6]),
    withPrevious(ctx[0], "affiliate", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6], Prisma.sql`AND s."refCode" IS NOT NULL`),
    withPrevious(ctx[0], "promo", ctx[1], ctx[2], ctx[3], ctx[4], ctx[5], ctx[6], Prisma.sql`AND s."promoCode" IS NOT NULL`),
  ]);
  // First touch is about the visitor, not the visit, so visit filters do not apply to it.
  const [ftChannels, ftSources] = info.source === "live"
    ? await Promise.all([firstTouch(db, "firstChannel", range, tz), firstTouch(db, "firstSource", range, tz)])
    : [null, null];
  const notes: string[] = [];
  if (info.note) notes.push(info.note);
  if (info.source === "summary") notes.push("Channel, source and campaign detail is only kept for the detailed visit period.");
  if (filtersApplied && ftChannels) notes.push("First touch tables show all new visitors. Visit filters do not apply to them.");
  return {
    range, compareRange, timezone: tz, info, compareInfo: cInfo,
    channels, sources, campaigns, referrers, landingPages, affiliates, promos,
    firstTouchChannels: ftChannels, firstTouchSources: ftSources, notes,
  };
}

// ── Pages and behavior ──────────────────────────────────────────────────────

export interface PageRow {
  path: string;
  content: string | null;
  views: number;
  visitors: number;
  sessions: number;
  engagedMs: number;
  engagementSamples: number;
  scroll25: number;
  scroll50: number;
  scroll75: number;
  scroll100: number;
  ctaClicks: number;
  downloads: number;
  outbound: number;
  entrances: number;
  exits: number;
  lcpP75: number | null;
  inpP75: number | null;
  clsP75: number | null;
  vitalsSamples: number;
}

export interface PathRow { from: string; to: string; count: number }
export interface EventRow { name: string; detail: string; count: number }

export interface PagesReport {
  range: LocalRange;
  timezone: string;
  info: RangeInfo;
  /** First day detailed events still exist. Earlier days in the range have no page detail. */
  eventFloor: string;
  eventsPartial: boolean;
  pages: PageRow[];
  paths: PathRow[];
  clicks: EventRow[];
  notFound: { count: number };
  notes: string[];
}

const keyOf = (path: string | null, content: string | null) => `${path ?? ""}|${content ?? ""}`;

export async function pagesReport(db: Db, config: AnalyticsConfig, range: LocalRange, f: ReportFilters, now: Date): Promise<PagesReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const base = rangeInfo(range, cov, filtersApplied);
  // Page detail lives in events, which are kept for less time than visits.
  const eventRange: LocalRange = { from: range.from < cov.eventFloor ? cov.eventFloor : range.from, to: range.to };
  const eventsPartial = range.from < cov.eventFloor;
  const empty: PagesReport = { range, timezone: tz, info: base, eventFloor: cov.eventFloor, eventsPartial, pages: [], paths: [], clicks: [], notFound: { count: 0 }, notes: [] };
  if (base.source === "none") return { ...empty, notes: base.note ? [base.note] : [] };
  if (eventRange.from > eventRange.to) {
    return { ...empty, info: { availability: "none", source: "none", note: null }, notes: [`Page detail is kept for ${config.eventRetentionDays} days, so nothing is available for this period.`] };
  }

  const { start, end } = rangeBounds(eventRange, tz);
  const w = Prisma.sql`e."occurredAt" >= ${iso(start)}::timestamp AND e."occurredAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))}`;
  const content = Prisma.raw(`e."props"->>'content'`);

  const [views, engagement, scrolls, clicks, vitals, entr, exits, paths, nf] = await Promise.all([
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e."path" AS path, ${content} AS content, count(*)::int AS views, count(DISTINCT s."visitorId")::int AS visitors, count(DISTINCT e."sessionId")::int AS sessions
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" = 'page_view' AND ${w} GROUP BY 1, 2 ORDER BY views DESC, path LIMIT 500`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e."path" AS path, ${content} AS content, coalesce(sum((e."props"->>'ms')::bigint), 0)::bigint AS ms, count(*)::int AS samples
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" = 'page_engagement' AND ${w} GROUP BY 1, 2`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e."path" AS path, ${content} AS content, (e."props"->>'depth')::int AS depth, count(*)::int AS n
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" = 'scroll_depth' AND ${w} GROUP BY 1, 2, 3`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e."path" AS path, ${content} AS content, e."name" AS name, coalesce(e."props"->>'name', e."props"->>'host', e."props"->>'file', '') AS detail, count(*)::int AS n
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" IN ('cta_click', 'file_download', 'outbound_click') AND ${w} GROUP BY 1, 2, 3, 4`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT e."path" AS path, ${content} AS content, count(*)::int AS samples,
             percentile_cont(0.75) WITHIN GROUP (ORDER BY (e."props"->>'lcp')::numeric) FILTER (WHERE e."props" ? 'lcp') AS lcp,
             percentile_cont(0.75) WITHIN GROUP (ORDER BY (e."props"->>'inp')::numeric) FILTER (WHERE e."props" ? 'inp') AS inp,
             percentile_cont(0.75) WITHIN GROUP (ORDER BY (e."props"->>'cls')::numeric) FILTER (WHERE e."props" ? 'cls') AS cls
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" = 'web_vitals' AND ${w} GROUP BY 1, 2`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT s."landingPath" AS path, count(*)::int AS n FROM "AnalyticsSession" s
       WHERE s."startedAt" >= ${iso(start)}::timestamp AND s."startedAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))} AND s."landingPath" IS NOT NULL GROUP BY 1`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT s."exitPath" AS path, count(*)::int AS n FROM "AnalyticsSession" s
       WHERE s."startedAt" >= ${iso(start)}::timestamp AND s."startedAt" < ${iso(end)}::timestamp ${andAll(sessionConds(f))} AND s."exitPath" IS NOT NULL GROUP BY 1`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      WITH pv AS (
        SELECT e."sessionId", e."path", lag(e."path") OVER (PARTITION BY e."sessionId" ORDER BY e."occurredAt", e."id") AS prev
          FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
         WHERE e."name" = 'page_view' AND ${w})
      SELECT prev AS "from", "path" AS "to", count(*)::int AS n FROM pv
       WHERE prev IS NOT NULL AND prev <> "path" GROUP BY 1, 2 ORDER BY n DESC, 1, 2 LIMIT 25`),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" = 'page_not_found' AND ${w}`),
  ]);

  const map = new Map<string, PageRow>();
  const row = (path: string, c: string | null): PageRow => {
    const k = keyOf(path, c);
    let r = map.get(k);
    if (!r) {
      r = { path, content: c, views: 0, visitors: 0, sessions: 0, engagedMs: 0, engagementSamples: 0, scroll25: 0, scroll50: 0, scroll75: 0, scroll100: 0, ctaClicks: 0, downloads: 0, outbound: 0, entrances: 0, exits: 0, lcpP75: null, inpP75: null, clsP75: null, vitalsSamples: 0 };
      map.set(k, r);
    }
    return r;
  };
  const cs = (v: unknown) => (v === null || v === undefined ? null : String(v));
  for (const v of views) { const r = row(String(v.path), cs(v.content)); r.views = num(v.views); r.visitors = num(v.visitors); r.sessions = num(v.sessions); }
  for (const v of engagement) { const r = map.get(keyOf(String(v.path), cs(v.content))); if (r) { r.engagedMs = num(v.ms); r.engagementSamples = num(v.samples); } }
  for (const v of scrolls) {
    const r = map.get(keyOf(String(v.path), cs(v.content)));
    if (!r) continue;
    const d = num(v.depth);
    if (d === 25) r.scroll25 = num(v.n); else if (d === 50) r.scroll50 = num(v.n); else if (d === 75) r.scroll75 = num(v.n); else if (d === 100) r.scroll100 = num(v.n);
  }
  const clickRows = new Map<string, EventRow>();
  for (const v of clicks) {
    const r = map.get(keyOf(String(v.path), cs(v.content)));
    const n = num(v.n);
    if (r) { if (v.name === "cta_click") r.ctaClicks += n; else if (v.name === "file_download") r.downloads += n; else r.outbound += n; }
    const ck = `${v.name}|${v.detail}`;
    const e = clickRows.get(ck) ?? { name: String(v.name), detail: String(v.detail ?? ""), count: 0 };
    e.count += n;
    clickRows.set(ck, e);
  }
  for (const v of vitals) {
    const r = map.get(keyOf(String(v.path), cs(v.content)));
    if (!r) continue;
    r.vitalsSamples = num(v.samples);
    r.lcpP75 = v.lcp === null || v.lcp === undefined ? null : Math.round(Number(v.lcp));
    r.inpP75 = v.inp === null || v.inp === undefined ? null : Math.round(Number(v.inp));
    r.clsP75 = v.cls === null || v.cls === undefined ? null : Math.round(Number(v.cls)) / 1000;
  }
  const entrances = new Map(entr.map((r) => [String(r.path), num(r.n)]));
  const exitMap = new Map(exits.map((r) => [String(r.path), num(r.n)]));
  // Entrances and exits are per page template, so they are shown on the row that has no content slug.
  for (const r of map.values()) { if (r.content === null) { r.entrances = entrances.get(r.path) ?? 0; r.exits = exitMap.get(r.path) ?? 0; } }

  const notes: string[] = [];
  if (base.note) notes.push(base.note);
  if (eventsPartial) notes.push(`Page detail is kept for ${config.eventRetentionDays} days, so this report starts on ${cov.eventFloor}.`);
  notes.push("Speed figures are field measurements from real visitors' browsers on the first page of a visit, shown at the 75th percentile. They are not lab tests, and interaction speed (INP) is approximate.");
  return {
    range, timezone: tz, info: base, eventFloor: cov.eventFloor, eventsPartial,
    pages: [...map.values()].sort((a, b) => b.views - a.views || a.path.localeCompare(b.path)),
    paths: paths.map((p) => ({ from: String(p.from), to: String(p.to), count: num(p.n) })),
    clicks: [...clickRows.values()].sort((a, b) => b.count - a.count || a.detail.localeCompare(b.detail)).slice(0, 100),
    notFound: { count: num(nf[0]?.n) },
    notes,
  };
}

// ── Audience and geography ──────────────────────────────────────────────────

export interface StateRow {
  region: string;
  visitors: number;
  sessions: number;
  engagedRate: number | null;
  previousVisitors: number | null;
  changePct: number | null;
  activeAffiliates: number;
}

export interface AudienceReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  info: RangeInfo;
  minCell: number;
  countries: BreakdownRow[] | null;
  devices: BreakdownRow[] | null;
  browsers: BreakdownRow[] | null;
  systems: BreakdownRow[] | null;
  screens: BreakdownRow[] | null;
  languages: BreakdownRow[] | null;
  visitorTypes: BreakdownRow[] | null;
  auth: BreakdownRow[] | null;
  states: StateRow[] | null;
  /** Places folded into "Other" because they had fewer visits than the minimum. */
  foldedPlaces: number;
  /** States with enough visitors to report and no active affiliate. */
  uncovered: StateRow[];
  notes: string[];
}

/** Active affiliates per state, using the same definition as the dashboard coverage map. */
export async function affiliateCountsByState(db: PrismaClient): Promise<Record<string, number>> {
  const { normalizeStateAbbr } = await import("../us-states");
  const rows = await db.territoryAssignment.findMany({
    where: { status: "ACTIVE", user: { affiliateAssignments: { some: { status: "ACTIVE" } } } },
    select: { userId: true, territory: { select: { state: true } } },
  });
  const byState = new Map<string, Set<string>>();
  for (const r of rows) {
    const abbr = normalizeStateAbbr(r.territory.state);
    if (!abbr || !r.userId) continue;
    (byState.get(abbr) ?? byState.set(abbr, new Set()).get(abbr)!).add(r.userId);
  }
  return Object.fromEntries([...byState].map(([k, v]) => [k, v.size]));
}

export async function audienceReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, f: ReportFilters, now: Date,
  affiliates: Record<string, number>,
): Promise<AudienceReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const info = rangeInfo(range, cov, filtersApplied);
  const cInfo = compareRange ? rangeInfo(compareRange, cov, filtersApplied) : null;
  const min = config.minCellSize;
  const base = { range, compareRange, timezone: tz, info, minCell: min };
  if (info.source !== "live") {
    return { ...base, countries: null, devices: null, browsers: null, systems: null, screens: null, languages: null, visitorTypes: null, auth: null, states: null, foldedPlaces: 0, uncovered: [], notes: info.note ? [info.note] : [] };
  }
  const [countriesRaw, devices, browsers, systems, screens, languages, visitorTypes, auth, statesRaw, prevStates] = await Promise.all([
    breakdown(db, "country", range, tz, f),
    breakdown(db, "device", range, tz, f),
    breakdown(db, "browser", range, tz, f),
    breakdown(db, "os", range, tz, f),
    breakdown(db, "screen", range, tz, f),
    breakdown(db, "language", range, tz, f),
    breakdown(db, "visitorType", range, tz, f),
    breakdown(db, "auth", range, tz, f),
    breakdown(db, "region", range, tz, f, 200, Prisma.sql`AND s."country" = 'US' AND s."region" IS NOT NULL`),
    compareRange && cInfo?.source === "live" ? breakdown(db, "region", compareRange, tz, f, 200, Prisma.sql`AND s."country" = 'US' AND s."region" IS NOT NULL`) : Promise.resolve(null),
  ]);
  const countries = foldSmall(countriesRaw, min);
  const prevMap = prevStates ? new Map(prevStates.map((r) => [r.key, r.visitors])) : null;
  const stateRows: StateRow[] = statesRaw
    .filter((r) => r.key !== null && r.sessions >= min)
    .map((r) => {
      const prev = prevMap ? prevMap.get(r.key) ?? 0 : null;
      return {
        region: r.key as string, visitors: r.visitors, sessions: r.sessions,
        engagedRate: r.sessions > 0 ? r.engagedSessions / r.sessions : null,
        previousVisitors: prev,
        changePct: prev && prev > 0 ? ((r.visitors - prev) / prev) * 100 : null,
        activeAffiliates: affiliates[r.key as string] ?? 0,
      };
    });
  const folded = statesRaw.filter((r) => r.key !== null && r.sessions < min).length;
  const uncovered = stateRows.filter((s) => s.activeAffiliates === 0).sort((a, b) => b.visitors - a.visitors);
  const notes: string[] = [];
  if (info.note) notes.push(info.note);
  notes.push("Location is the approximate place a visit came from, worked out when the page was requested. It is not where a member lives or where an affiliate works, and no addresses are stored.");
  if (folded + countries.folded > 0) notes.push(`Places with fewer than ${min} visits are grouped as Other.`);
  return {
    ...base, countries: countries.rows, devices, browsers, systems, screens, languages, visitorTypes, auth,
    states: stateRows, foldedPlaces: folded + countries.folded, uncovered, notes,
  };
}

export { dayCount, addDays };
