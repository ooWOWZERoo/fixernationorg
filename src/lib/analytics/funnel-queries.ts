// The funnel engine and the funnels report (Phase 3). Read only.
//
// How a website funnel is counted (one SQL statement per funnel):
//   step 1  each visitor's earliest visit in the dates that matches the filters;
//   step N  of those visitors, the ones who also have the step's page view or
//           event at or after the time they reached step N-1, before the end
//           of the dates.
// So a visitor counts at a step only after counting at every step before it,
// in order. Counting is by visitor (a browser), never by event, so someone who
// opens the sign-up page five times counts once.
//
// Where the numbers come from, and what "not available" means:
//   - Visits and page views exist only from the day collection began, and
//     events only for the retention period. A step that cannot be measured
//     for the dates chosen is "not available", never 0.
//   - Outcome events (account created, membership started...) exist only from
//     the day Phase 3 began recording them. Earlier days are "not available".
//   - Each outcome step also shows the count of real records for the dates, so
//     the gap between "records" and "linked to a tracked visit" is visible.

import { Prisma } from "@prisma/client";
import type { AnalyticsConfig } from "./config";
import { SERVER_EVENT_NAMES } from "./events";
import type { ReportFilters } from "./filters";
import {
  MEMBER_FUNNEL, VISITOR_FUNNELS, buildSteps, countMetric, eventNamesUsed, isLowSample, overallRate,
  type FunnelDef, type SourceKey, type StepInput, type StepResult,
} from "./funnels";
import { localDate, rangeBounds, type LocalRange } from "./ranges";
import {
  NOT_TEST_EMAIL, andAll, businessCounts, iso, loadCoverage, num, rangeInfo, sessionConds, unavailable,
  type Coverage, type Db, type Metric, type RangeInfo,
} from "./reports";

export type SourceCounts = Record<SourceKey, number>;

/** Real-record counts for the dates. Test accounts and spam are left out, as in the Overview. */
export async function sourceCounts(db: Db, range: LocalRange, tz: string): Promise<SourceCounts> {
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const [biz, verified, provider, ambassador, rsvps] = await Promise.all([
    businessCounts(db, range, tz),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "User" u
       WHERE u."emailVerified" >= ${a}::timestamp AND u."emailVerified" < ${b}::timestamp AND ${NOT_TEST_EMAIL('u."email"')}`),
    applicationCount(db, "PROVIDER", a, b),
    applicationCount(db, "AMBASSADOR", a, b),
    db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM "EventRsvp" r JOIN "User" u ON u."id" = r."userId"
       WHERE r."status"::text = 'REGISTERED' AND r."createdAt" >= ${a}::timestamp AND r."createdAt" < ${b}::timestamp
         AND ${NOT_TEST_EMAIL('u."email"')}`),
  ]);
  return {
    registrations: biz.registrations,
    emailVerified: num(verified[0]?.n),
    newsletter: biz.newsletter,
    newMemberships: biz.newMemberships,
    providerApplications: provider,
    ambassadorApplications: ambassador,
    eventRsvps: num(rsvps[0]?.n),
  };
}

async function applicationCount(db: Db, type: "PROVIDER" | "AMBASSADOR", a: string, b: string): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT count(*)::int AS n FROM "UserApplication" ap
     WHERE ap."type"::text = ${type} AND ap."submittedAt" >= ${a}::timestamp AND ap."submittedAt" < ${b}::timestamp
       AND ap."markedSpam" = false AND ${NOT_TEST_EMAIL('ap."email"')}`);
  return num(rows[0]?.n);
}

// ── When each kind of event began ───────────────────────────────────────────

export interface OutcomeCoverage {
  /** First local day any server-written event exists, or null if there are none. */
  startDay: string | null;
}

export async function loadOutcomeCoverage(db: Db, tz: string): Promise<OutcomeCoverage> {
  const rows = await db.$queryRaw<{ t: Date | null }[]>`
    SELECT min("occurredAt") AS t FROM "AnalyticsEvent" WHERE "name" = ANY(${SERVER_EVENT_NAMES as string[]}::text[])`;
  return { startDay: rows[0]?.t ? localDate(new Date(rows[0].t), tz) : null };
}

// ── Website funnels ─────────────────────────────────────────────────────────

interface Availability {
  /** How many leading steps can be measured. */
  measurable: number;
  /** Plain-words reason for each step that cannot be, by step index. */
  notes: (string | null)[];
}

/** Decide which steps can be measured for these dates, and say why not. Pure. */
export function stepAvailability(def: FunnelDef, range: LocalRange, info: RangeInfo, cov: Coverage, outcomes: OutcomeCoverage): Availability {
  const notes: (string | null)[] = def.steps.map(() => null);
  if (info.source !== "live") {
    const why = info.note ?? "No visits were collected for these dates.";
    return { measurable: 0, notes: notes.map(() => why) };
  }
  let measurable = def.steps.length;
  const stop = (i: number, why: string) => {
    for (let j = i; j < def.steps.length; j++) notes[j] = notes[j] ?? why;
    measurable = Math.min(measurable, i);
  };
  for (let i = 1; i < def.steps.length; i++) {
    const m = def.steps[i].match;
    if (range.from < cov.eventFloor) {
      stop(i, "Page and event detail is kept for a limited time, and these dates are older than that.");
      break;
    }
    if (m.kind === "event") {
      if (!outcomes.startDay) {
        stop(i, "Outcomes have not started being recorded yet, so this step cannot be shown.");
        break;
      }
      if (range.to < outcomes.startDay) {
        stop(i, `Outcomes have been recorded only since ${outcomes.startDay}, which is after these dates.`);
        break;
      }
      if (range.from < outcomes.startDay) notes[i] = `Recorded only since ${outcomes.startDay}. Earlier days in this period are not included.`;
    }
  }
  return { measurable, notes };
}

export interface ChannelRow {
  channel: string | null;
  entered: number;
  completed: number;
}

export interface FunnelRaw {
  counts: (number | null)[];
  channels: ChannelRow[] | null;
  revenueCents: number | null;
  otherCurrencyPayments: number;
}

/** Build and run the one statement that counts a website funnel. */
export async function runVisitorFunnel(
  db: Db, def: FunnelDef, measurable: number, range: LocalRange, tz: string, f: ReportFilters,
): Promise<FunnelRaw> {
  const counts: (number | null)[] = def.steps.map(() => null);
  if (measurable < 1) return { counts, channels: null, revenueCents: null, otherCurrencyPayments: 0 };
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const n = measurable;

  const ctes: Prisma.Sql[] = [
    Prisma.sql`s1 AS (
      SELECT DISTINCT ON (s."visitorId") s."visitorId" AS v, s."startedAt" AS t, s."channel" AS channel
        FROM "AnalyticsSession" s
       WHERE s."startedAt" >= ${a}::timestamp AND s."startedAt" < ${b}::timestamp ${andAll(sessionConds(f))}
       ORDER BY s."visitorId", s."startedAt")`,
  ];
  let revenueStep: number | null = null;
  for (let i = 2; i <= n; i++) {
    const m = def.steps[i - 1].match;
    const prev = Prisma.raw(`s${i - 1}`);
    const me = Prisma.raw(`s${i}`);
    const what =
      m.kind === "page"
        ? Prisma.sql`e."name" = 'page_view' AND e."path" = ANY(${m.paths}::text[])`
        : m.kind === "event"
          ? Prisma.sql`e."name" = ${m.name}`
          : Prisma.sql`false`;
    const isPurchase = m.kind === "event" && m.name === "purchase_completed";
    if (isPurchase) revenueStep = i;
    const money = isPurchase
      ? Prisma.sql`, coalesce(sum((e."props"->>'amountCents')::numeric) FILTER (WHERE e."props"->>'currency' = 'usd'), 0) AS cents,
                    count(*) FILTER (WHERE coalesce(e."props"->>'currency', '') <> 'usd') AS other`
      : Prisma.empty;
    ctes.push(Prisma.sql`${me} AS (
      SELECT p.v, min(e."occurredAt") AS t ${money}
        FROM ${prev} p
        JOIN "AnalyticsSession" x ON x."visitorId" = p.v AND x."startedAt" >= ${a}::timestamp AND x."startedAt" < ${b}::timestamp
        JOIN "AnalyticsEvent" e ON e."sessionId" = x."id"
       WHERE ${what} AND e."occurredAt" >= p.t AND e."occurredAt" < ${b}::timestamp
       GROUP BY p.v)`);
  }

  const last = Prisma.raw(`s${n}`);
  const parts: Prisma.Sql[] = [];
  for (let i = 1; i <= n; i++) parts.push(Prisma.sql`SELECT 'step' AS kind, ${i}::int AS idx, NULL::text AS label, count(*)::numeric AS n FROM ${Prisma.raw(`s${i}`)}`);
  if (n >= 2) {
    parts.push(Prisma.sql`SELECT 'entered', 0, coalesce(channel, 'direct'), count(*)::numeric FROM s1 GROUP BY 3`);
    parts.push(Prisma.sql`SELECT 'done', 0, coalesce(s1.channel, 'direct'), count(*)::numeric FROM s1 JOIN ${last} z ON z.v = s1.v GROUP BY 3`);
  }
  if (revenueStep !== null) {
    const rs = Prisma.raw(`s${revenueStep}`);
    parts.push(Prisma.sql`SELECT 'revenue', 0, NULL, coalesce(sum(cents), 0) FROM ${rs}`);
    parts.push(Prisma.sql`SELECT 'other', 0, NULL, coalesce(sum(other), 0) FROM ${rs}`);
  }

  const rows = await db.$queryRaw<{ kind: string; idx: number; label: string | null; n: unknown }[]>(
    Prisma.sql`WITH ${Prisma.join(ctes, ",\n")} ${Prisma.join(parts, "\nUNION ALL\n")}`,
  );

  let revenueCents: number | null = null;
  let other = 0;
  const entered = new Map<string, number>();
  const done = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === "step") counts[Number(r.idx) - 1] = num(r.n);
    else if (r.kind === "entered") entered.set(String(r.label), num(r.n));
    else if (r.kind === "done") done.set(String(r.label), num(r.n));
    else if (r.kind === "revenue") revenueCents = num(r.n);
    else if (r.kind === "other") other = num(r.n);
  }
  const channels =
    n >= 2 && n === def.steps.length
      ? [...entered.entries()].map(([channel, e]) => ({ channel, entered: e, completed: done.get(channel) ?? 0 })).sort((x, y) => y.entered - x.entered)
      : null;
  return { counts, channels, revenueCents, otherCurrencyPayments: other };
}

/** Events recorded in the dates by name, regardless of the earlier steps. */
export async function trackedEventTotals(db: Db, names: string[], range: LocalRange, tz: string): Promise<Record<string, number>> {
  if (names.length === 0) return {};
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<{ name: string; n: number }[]>(Prisma.sql`
    SELECT "name", count(*)::int AS n FROM "AnalyticsEvent"
     WHERE "name" = ANY(${names}::text[]) AND "occurredAt" >= ${iso(start)}::timestamp AND "occurredAt" < ${iso(end)}::timestamp
     GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [r.name, num(r.n)]));
}

// ── Member funnel (records only) ────────────────────────────────────────────

export async function runMemberFunnel(db: Db, range: LocalRange, tz: string): Promise<(number | null)[]> {
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT count(*)::int AS created,
           count(*) FILTER (WHERE u."emailVerified" IS NOT NULL)::int AS verified,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "UserMembership" m WHERE m."userId" = u."id"
                                           AND m."source"::text = 'STRIPE' AND m."status"::text <> 'INCOMPLETE'))::int AS membership,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM "UserMembership" m WHERE m."userId" = u."id"
                                           AND m."source"::text = 'STRIPE' AND m."status"::text IN ('ACTIVE', 'TRIALING')))::int AS active
      FROM "User" u
     WHERE u."createdAt" >= ${iso(start)}::timestamp AND u."createdAt" < ${iso(end)}::timestamp AND ${NOT_TEST_EMAIL('u."email"')}`);
  const r = rows[0] ?? {};
  return [num(r.created), num(r.verified), num(r.membership), num(r.active)];
}

// ── The report ──────────────────────────────────────────────────────────────

export interface FunnelResult {
  key: string;
  label: string;
  description: string;
  unit: "visitors" | "members";
  steps: StepResult[];
  overall: Metric;
  previousOverall: Metric | null;
  lowSample: boolean;
  /** Entry channel of each visitor's first visit in the dates, with how many finished. */
  byChannel: ChannelRow[] | null;
  /** First payments from US dollar checkouts, in cents. Null when the funnel has no payment step or it cannot be measured. */
  revenueCents: number | null;
  otherCurrencyPayments: number;
  /** Why the whole funnel is blank or partial, if it is. */
  note: string | null;
}

export interface FunnelsReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  info: RangeInfo;
  compareInfo: RangeInfo | null;
  filtersApplied: boolean;
  funnels: FunnelResult[];
  notes: string[];
}

interface Evaluated {
  counts: (number | null)[];
  notes: (string | null)[];
  raw: FunnelRaw | null;
}

async function evaluateVisitorFunnel(
  db: Db, def: FunnelDef, range: LocalRange, tz: string, f: ReportFilters, info: RangeInfo, cov: Coverage, outcomes: OutcomeCoverage,
): Promise<Evaluated> {
  const av = stepAvailability(def, range, info, cov, outcomes);
  const raw = await runVisitorFunnel(db, def, av.measurable, range, tz, f);
  return { counts: raw.counts, notes: av.notes, raw };
}

export async function funnelsReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, f: ReportFilters, now: Date,
): Promise<FunnelsReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const info = rangeInfo(range, cov, filtersApplied);
  const cInfo = compareRange ? rangeInfo(compareRange, cov, filtersApplied) : null;
  const outcomes = await loadOutcomeCoverage(db, tz);
  const names = eventNamesUsed(VISITOR_FUNNELS) as string[];

  const [src, tracked] = await Promise.all([sourceCounts(db, range, tz), trackedEventTotals(db, names, range, tz)]);

  const funnels: FunnelResult[] = [];
  for (const def of VISITOR_FUNNELS) {
    const cur = await evaluateVisitorFunnel(db, def, range, tz, f, info, cov, outcomes);
    const prev = compareRange && cInfo ? await evaluateVisitorFunnel(db, def, compareRange, tz, f, cInfo, cov, outcomes) : null;
    const inputs: StepInput[] = def.steps.map((s, i) => ({
      def: s,
      count: cur.counts[i],
      previous: prev ? prev.counts[i] : null,
      sourceTotal: s.source && !filtersApplied ? src[s.source] : null,
      trackedTotal: s.match.kind === "event" && s.source ? (tracked[s.match.name] ?? 0) : null,
      note: cur.notes[i],
    }));
    const steps = buildSteps(inputs, compareRange !== null);
    const prevSteps = prev ? buildSteps(def.steps.map((s, i) => ({ def: s, count: prev.counts[i], previous: null, sourceTotal: null, trackedTotal: null, note: null })), false) : null;
    const rate = overallRate(steps);
    const prevRate = prevSteps ? overallRate(prevSteps) : null;
    funnels.push({
      key: def.key, label: def.label, description: def.description, unit: def.unit, steps,
      overall: rate === null ? unavailable() : countMetric(rate),
      previousOverall: compareRange ? (prevRate === null ? unavailable() : countMetric(prevRate)) : null,
      lowSample: isLowSample(steps),
      byChannel: cur.raw?.channels ?? null,
      revenueCents: cur.raw?.revenueCents ?? null,
      otherCurrencyPayments: cur.raw?.otherCurrencyPayments ?? 0,
      note: cur.notes.find((x) => x !== null) ?? null,
    });
  }

  // Member funnel: records only, so it needs neither visits nor tracking, but it cannot honor visit filters.
  {
    const def = MEMBER_FUNNEL;
    const blocked = filtersApplied ? "Not shown while filters are on, because accounts are not tied to visit details." : null;
    const cur = blocked ? def.steps.map(() => null) : await runMemberFunnel(db, range, tz);
    const prev = compareRange && !blocked ? await runMemberFunnel(db, compareRange, tz) : compareRange ? def.steps.map(() => null) : null;
    const steps = buildSteps(
      def.steps.map((s, i) => ({
        def: s, count: cur[i], previous: prev ? prev[i] : null,
        sourceTotal: null, trackedTotal: null, note: blocked,
      })),
      compareRange !== null,
    );
    const rate = overallRate(steps);
    const prevSteps = prev ? buildSteps(def.steps.map((s, i) => ({ def: s, count: prev[i], previous: null, sourceTotal: null, trackedTotal: null, note: null })), false) : null;
    const prevRate = prevSteps ? overallRate(prevSteps) : null;
    funnels.push({
      key: def.key, label: def.label, description: def.description, unit: "members", steps,
      overall: rate === null ? unavailable() : countMetric(rate),
      previousOverall: compareRange ? (prevRate === null ? unavailable() : countMetric(prevRate)) : null,
      lowSample: isLowSample(steps), byChannel: null, revenueCents: null, otherCurrencyPayments: 0, note: blocked,
    });
  }

  const notes: string[] = [];
  if (info.note) notes.push(info.note);
  if (cInfo?.note && compareRange) notes.push(`Comparison period: ${cInfo.note}`);
  notes.push("Website funnels count visitors (browsers) who did every step in order inside the selected dates. A visitor who finishes after the end date is not counted as finished.");
  notes.push("Only visitors who allowed analytics can be followed. The record counts beside each step show how many real records exist, so the gap is visible.");
  return { range, compareRange, timezone: tz, info, compareInfo: cInfo, filtersApplied, funnels, notes };
}
