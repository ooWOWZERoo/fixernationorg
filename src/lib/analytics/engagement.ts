// Member engagement (Phase 4). Read only, counted from the member records.
//
// The definition, approved by the owner on 2026-12-24 (decision D11):
//   Eligible members: people with an active or trialing membership (Stripe,
//   gift or manually granted) on the last day of the period.
//   Engaged: an eligible member who did at least one counted action inside the
//   period. Counted actions: a daily check-in (that it was done, nothing from
//   inside it), a completed challenge step or pathway stage, a completed plan
//   action, a post or comment in a group, an event registration, a saved
//   Morning Boost or blog favorite.
//   Member Engagement Rate = engaged members / eligible members.
//
// What this file will not read. Check-ins are counted from who and when only.
// Mood, energy, notes, reflections, messages, post and comment text, plan
// titles and issue topics are never selected. ACTION_SOURCES lists every column
// each source reads, and a unit test fails if one is not on the allowed list.
//
// Known approximation: membership history is not stored, only the current
// status. For a past period a member counts as eligible if their membership had
// started and is still active or trialing, or was cancelled with its paid
// period reaching the end of that period. Someone whose status changed more
// than once can be misplaced. The page says so.

import { Prisma } from "@prisma/client";
import type { AnalyticsConfig } from "./config";
import { addDays, dayCount, dayStartUtc, rangeBounds, type LocalRange } from "./ranges";
import { NOT_TEST_EMAIL, iso, loadCoverage, metric, num, unavailable, type Db, type Metric } from "./reports";

// ── What counts ─────────────────────────────────────────────────────────────

export type ActionGroup = "checkin" | "progress" | "plan" | "community" | "event" | "favorite";

export const GROUP_LABELS: Record<ActionGroup, string> = {
  checkin: "Daily check-in",
  progress: "Challenge steps and pathway stages",
  plan: "Completed plan actions",
  community: "Posts and comments",
  event: "Event registrations",
  favorite: "Saved favorites",
};

export interface ActionSource {
  key: string;
  group: ActionGroup;
  /** Static SQL, never built from input. */
  from: string;
  user: string;
  at: string;
  where?: string;
  /** Every column this source reads. A test checks each is on ALLOWED_COLUMNS. */
  columns: string[];
}

export const ACTION_SOURCES: ActionSource[] = [
  { key: "checkin", group: "checkin", from: `"DailyCheckIn" x`, user: `x."userId"`, at: `x."createdAt"`, columns: ["userId", "createdAt"] },
  {
    key: "challenge_step", group: "progress", from: `"ChallengeCompletion" x JOIN "ChallengeEnrollment" en ON en."id" = x."enrollmentId"`,
    user: `en."userId"`, at: `x."completedAt"`, columns: ["userId", "completedAt", "enrollmentId", "id"],
  },
  {
    key: "pathway_stage", group: "progress", from: `"PathwayProgress" x JOIN "PathwayEnrollment" en ON en."id" = x."enrollmentId"`,
    user: `en."userId"`, at: `x."completedAt"`, columns: ["userId", "completedAt", "enrollmentId", "id"],
  },
  {
    key: "plan_action", group: "plan", from: `"MemberAction" x`, user: `x."userId"`, at: `x."completedAt"`,
    where: `x."status"::text = 'COMPLETED' AND x."completedAt" IS NOT NULL`, columns: ["userId", "completedAt", "status"],
  },
  { key: "post", group: "community", from: `"Post" x`, user: `x."authorId"`, at: `x."createdAt"`, where: `x."deletedAt" IS NULL`, columns: ["authorId", "createdAt", "deletedAt"] },
  { key: "comment", group: "community", from: `"Comment" x`, user: `x."authorId"`, at: `x."createdAt"`, where: `x."deletedAt" IS NULL`, columns: ["authorId", "createdAt", "deletedAt"] },
  { key: "event_registration", group: "event", from: `"EventRsvp" x`, user: `x."userId"`, at: `x."createdAt"`, where: `x."status"::text = 'REGISTERED'`, columns: ["userId", "createdAt", "status"] },
  { key: "favorite_morning_boost", group: "favorite", from: `"MorningBoostFavorite" x`, user: `x."userId"`, at: `x."createdAt"`, columns: ["userId", "createdAt"] },
  { key: "favorite_blog", group: "favorite", from: `"BlogFavorite" x`, user: `x."userId"`, at: `x."createdAt"`, columns: ["userId", "createdAt"] },
];

/** The only columns an engagement source may read. Nothing that holds what a person wrote or felt. */
export const ALLOWED_COLUMNS = ["id", "userId", "authorId", "enrollmentId", "createdAt", "completedAt", "deletedAt", "status"] as const;

/** Column names that must never appear in a source. Checked by a unit test as a second guard. */
export const FORBIDDEN_COLUMNS = ["mood", "energy", "note", "reflection", "body", "description", "title", "message", "attachments", "topic"] as const;

function sourceSql(s: ActionSource, from: Date, to: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT ${Prisma.raw(s.user)} AS uid, ${Prisma.raw(s.at)} AS at, ${s.group}::text AS grp, ${s.key}::text AS act
      FROM ${Prisma.raw(s.from)}
     WHERE ${Prisma.raw(s.at)} >= ${iso(from)}::timestamp AND ${Prisma.raw(s.at)} < ${iso(to)}::timestamp
       ${s.where ? Prisma.sql`AND ${Prisma.raw(s.where)}` : Prisma.empty}`;
}

export function actionsSql(from: Date, to: Date): Prisma.Sql {
  return Prisma.join(ACTION_SOURCES.map((s) => sourceSql(s, from, to)), "\nUNION ALL\n");
}

/** Who is left out, following the same Insights settings as collection. */
export function memberExclusions(config: AnalyticsConfig): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (config.excludeTestAccounts) parts.push(NOT_TEST_EMAIL('u."email"'));
  if (config.excludeStaff) parts.push(Prisma.sql`u."adminRole"::text = 'NONE'`);
  return parts.length ? Prisma.sql`AND ${Prisma.join(parts, " AND ")}` : Prisma.empty;
}

/** True when a membership row counts as eligible at the instant `at`. The SQL below is the same rule. */
export function isEligibleAt(m: { createdAt: Date; status: string; currentPeriodEnd: Date | null }, at: Date): boolean {
  if (m.createdAt.getTime() >= at.getTime()) return false;
  if (m.status === "ACTIVE" || m.status === "TRIALING") return true;
  return m.status === "CANCELED" && m.currentPeriodEnd !== null && m.currentPeriodEnd.getTime() >= at.getTime();
}

const eligibleAtSql = (end: Prisma.Sql) => Prisma.sql`(
  m."createdAt" < ${end} AND (m."status"::text IN ('ACTIVE', 'TRIALING')
    OR (m."status"::text = 'CANCELED' AND m."currentPeriodEnd" >= ${end})))`;

// ── Windows ─────────────────────────────────────────────────────────────────

/** Seven-day buckets counted from the first day of the period. The last may be shorter. */
export function weekBuckets(range: LocalRange): LocalRange[] {
  const out: LocalRange[] = [];
  for (let from = range.from; from <= range.to; from = addDays(from, 7)) {
    const to = addDays(from, 6);
    out.push({ from, to: to > range.to ? range.to : to });
  }
  return out;
}

function addMonthsYmd(ymd: string, n: number): string {
  const [y, m] = ymd.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${String(Math.floor(t / 12)).padStart(4, "0")}-${String((t % 12) + 1).padStart(2, "0")}-01`;
}

/** The last `count` calendar months ending with the month of `anchor`, oldest first, as first-of-month dates. */
export function monthStarts(anchor: string, count: number): string[] {
  const first = `${anchor.slice(0, 7)}-01`;
  return Array.from({ length: count }, (_, i) => addMonthsYmd(first, i - (count - 1)));
}

// ── Counts ──────────────────────────────────────────────────────────────────

export interface WindowCount {
  eligible: number;
  engaged: number;
}

/** Eligible and engaged members for each window, in one statement. */
export async function windowCounts(db: Db, config: AnalyticsConfig, windows: { start: Date; end: Date }[]): Promise<WindowCount[]> {
  if (windows.length === 0) return [];
  const lo = new Date(Math.min(...windows.map((w) => w.start.getTime())));
  const hi = new Date(Math.max(...windows.map((w) => w.end.getTime())));
  const starts = windows.map((w) => iso(w.start));
  const ends = windows.map((w) => iso(w.end));
  const rows = await db.$queryRaw<{ i: number; eligible: number; engaged: number }[]>(Prisma.sql`
    WITH w AS (SELECT t.s, t.e, t.i FROM unnest(${starts}::timestamp[], ${ends}::timestamp[]) WITH ORDINALITY AS t(s, e, i)),
    acts AS (${actionsSql(lo, hi)}),
    mem AS (
      SELECT m."userId" AS uid, m."createdAt", m."status", m."currentPeriodEnd"
        FROM "UserMembership" m JOIN "User" u ON u."id" = m."userId"
       WHERE TRUE ${memberExclusions(config)})
    SELECT w.i::int AS i,
           (SELECT count(*) FROM mem m WHERE ${eligibleAtSql(Prisma.sql`w.e`)})::int AS eligible,
           (SELECT count(DISTINCT a.uid) FROM acts a JOIN mem m ON m.uid = a.uid
             WHERE a.at >= w.s AND a.at < w.e AND ${eligibleAtSql(Prisma.sql`w.e`)})::int AS engaged
      FROM w ORDER BY w.i`);
  const byIndex = new Map(rows.map((r) => [Number(r.i), r]));
  return windows.map((_, k) => {
    const r = byIndex.get(k + 1);
    return { eligible: num(r?.eligible), engaged: num(r?.engaged) };
  });
}

export interface GroupRow {
  group: ActionGroup;
  label: string;
  /** Eligible members who did this at least once. */
  members: number;
  /** How many times, by those members. */
  actions: number;
}

export async function groupCounts(db: Db, config: AnalyticsConfig, start: Date, end: Date): Promise<GroupRow[]> {
  const rows = await db.$queryRaw<{ grp: ActionGroup; members: number; actions: number }[]>(Prisma.sql`
    WITH acts AS (${actionsSql(start, end)}),
    mem AS (
      SELECT m."userId" AS uid, m."createdAt", m."status", m."currentPeriodEnd"
        FROM "UserMembership" m JOIN "User" u ON u."id" = m."userId"
       WHERE TRUE ${memberExclusions(config)})
    SELECT a.grp, count(DISTINCT a.uid)::int AS members, count(*)::int AS actions
      FROM acts a JOIN mem m ON m.uid = a.uid
     WHERE ${eligibleAtSql(Prisma.sql`${iso(end)}::timestamp`)}
     GROUP BY a.grp`);
  const by = new Map(rows.map((r) => [r.grp, r]));
  return (Object.keys(GROUP_LABELS) as ActionGroup[]).map((g) => ({
    group: g, label: GROUP_LABELS[g], members: num(by.get(g)?.members), actions: num(by.get(g)?.actions),
  }));
}

export interface CohortCell {
  engaged: number;
  /** Share of the cohort, 0 to 1. */
  rate: number;
  /** The month had not finished when this was read. */
  partial: boolean;
}

export interface CohortRow {
  /** First day of the month the memberships started. */
  month: string;
  size: number;
  /** One cell per month from the cohort month on. Months before it do not exist for this cohort. */
  cells: (CohortCell | null)[];
  lowSample: boolean;
}

export const COHORT_MONTHS = 6;
/** Fewer members than this in a cohort and its percentages move a lot with one person. */
export const COHORT_LOW_SAMPLE = 10;

export async function cohortRows(db: Db, config: AnalyticsConfig, anchor: string, tz: string, now: Date): Promise<CohortRow[]> {
  const months = monthStarts(anchor, COHORT_MONTHS);
  const bounds = months.map((m) => ({ start: dayStartUtc(m, tz), end: dayStartUtc(addMonthsYmd(m, 1), tz) }));
  const starts = bounds.map((b) => iso(b.start));
  const ends = bounds.map((b) => iso(b.end));
  const lo = bounds[0].start;
  const hi = bounds[bounds.length - 1].end;
  const [sizes, engaged] = await Promise.all([
    db.$queryRaw<{ j: number; n: number }[]>(Prisma.sql`
      WITH mo AS (SELECT t.s, t.e, t.i FROM unnest(${starts}::timestamp[], ${ends}::timestamp[]) WITH ORDINALITY AS t(s, e, i))
      SELECT mo.i::int AS j, count(*)::int AS n
        FROM "UserMembership" m JOIN "User" u ON u."id" = m."userId" JOIN mo ON m."createdAt" >= mo.s AND m."createdAt" < mo.e
       WHERE m."status"::text <> 'INCOMPLETE' ${memberExclusions(config)}
       GROUP BY 1`),
    db.$queryRaw<{ j: number; k: number; n: number }[]>(Prisma.sql`
      WITH mo AS (SELECT t.s, t.e, t.i FROM unnest(${starts}::timestamp[], ${ends}::timestamp[]) WITH ORDINALITY AS t(s, e, i)),
      acts AS (${actionsSql(lo, hi)}),
      coh AS (
        SELECT m."userId" AS uid, mo.i AS j
          FROM "UserMembership" m JOIN "User" u ON u."id" = m."userId" JOIN mo ON m."createdAt" >= mo.s AND m."createdAt" < mo.e
         WHERE m."status"::text <> 'INCOMPLETE' ${memberExclusions(config)})
      SELECT c.j::int AS j, mo.i::int AS k, count(DISTINCT a.uid)::int AS n
        FROM coh c JOIN mo ON mo.i >= c.j JOIN acts a ON a.uid = c.uid AND a.at >= mo.s AND a.at < mo.e
       GROUP BY 1, 2`),
  ]);
  const size = new Map(sizes.map((r) => [Number(r.j), num(r.n)]));
  const eng = new Map(engaged.map((r) => [`${r.j}:${r.k}`, num(r.n)]));
  return months.map((month, idx) => {
    const j = idx + 1;
    const n = size.get(j) ?? 0;
    const cells: (CohortCell | null)[] = [];
    for (let k = j; k <= months.length; k++) {
      const e = eng.get(`${j}:${k}`) ?? 0;
      cells.push(n === 0 ? null : { engaged: e, rate: e / n, partial: bounds[k - 1].end.getTime() > now.getTime() });
    }
    return { month, size: n, cells, lowSample: n > 0 && n < COHORT_LOW_SAMPLE };
  });
}

// ── Content ─────────────────────────────────────────────────────────────────

export interface ContentRow {
  route: string;
  slug: string;
  views: number;
  visitors: number;
}

export async function contentRows(db: Db, range: LocalRange, tz: string, limit = 50): Promise<ContentRow[]> {
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT e."path" AS route, e."props"->>'content' AS slug, count(*)::int AS views, count(DISTINCT s."visitorId")::int AS visitors
      FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
     WHERE e."name" = 'page_view' AND e."props"->>'content' IS NOT NULL
       AND e."occurredAt" >= ${iso(start)}::timestamp AND e."occurredAt" < ${iso(end)}::timestamp
     GROUP BY 1, 2 ORDER BY views DESC, slug LIMIT ${limit}`);
  return rows.map((r) => ({ route: String(r.route ?? ""), slug: String(r.slug ?? ""), views: num(r.views), visitors: num(r.visitors) }));
}

export interface FavoriteCounts {
  morningBoost: number;
  blog: number;
}

export async function favoriteCounts(db: Db, config: AnalyticsConfig, range: LocalRange, tz: string): Promise<FavoriteCounts> {
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const one = async (table: "MorningBoostFavorite" | "BlogFavorite") => {
    const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM ${Prisma.raw(`"${table}"`)} f JOIN "User" u ON u."id" = f."userId"
       WHERE f."createdAt" >= ${a}::timestamp AND f."createdAt" < ${b}::timestamp ${memberExclusions(config)}`);
    return num(rows[0]?.n);
  };
  const [morningBoost, blog] = await Promise.all([one("MorningBoostFavorite"), one("BlogFavorite")]);
  return { morningBoost, blog };
}

// ── The report ──────────────────────────────────────────────────────────────

export interface WeekPoint {
  /** First day of the bucket. */
  from: string;
  to: string;
  eligible: number;
  engaged: number;
  /** Null when there were no eligible members, so the chart leaves a gap. */
  rate: number | null;
}

export interface EngagementTotals {
  eligible: Metric;
  engaged: Metric;
  /** 0 to 1. Not available when nobody was eligible. */
  rate: Metric;
  notEngaged: Metric;
}

export interface EngagementReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  current: EngagementTotals;
  previous: EngagementTotals | null;
  weekly: WeekPoint[];
  groups: GroupRow[];
  cohorts: CohortRow[];
  cohortMonths: string[];
  content: ContentRow[] | null;
  contentNote: string | null;
  favorites: FavoriteCounts;
  /** Why the report is limited, if it is. Blank on a normal run. */
  notes: string[];
  /** True when nobody was eligible, so the page explains instead of drawing zeros. */
  empty: boolean;
}

export function totalsFrom(c: WindowCount): EngagementTotals {
  const rate = c.eligible === 0 ? unavailable() : metric(c.engaged / c.eligible);
  return { eligible: metric(c.eligible), engaged: metric(c.engaged), rate, notEngaged: metric(Math.max(c.eligible - c.engaged, 0)) };
}

export async function engagementReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, now: Date,
): Promise<EngagementReport> {
  const tz = config.reportingTimezone;
  const weeks = weekBuckets(range);
  const windows = [rangeBounds(range, tz), ...weeks.map((w) => rangeBounds(w, tz)), ...(compareRange ? [rangeBounds(compareRange, tz)] : [])];
  const cov = await loadCoverage(db, config, now);
  const { start, end } = rangeBounds(range, tz);

  const contentAvailable = cov.startDay !== null && range.to >= cov.startDay && range.from >= cov.eventFloor;
  const [counts, groups, cohorts, favorites, content] = await Promise.all([
    windowCounts(db, config, windows),
    groupCounts(db, config, start, end),
    cohortRows(db, config, range.to, tz, now),
    favoriteCounts(db, config, range, tz),
    contentAvailable ? contentRows(db, range, tz) : Promise.resolve(null),
  ]);

  const current = totalsFrom(counts[0]);
  const previous = compareRange ? totalsFrom(counts[counts.length - 1]) : null;
  const weekly: WeekPoint[] = weeks.map((w, i) => {
    const c = counts[1 + i];
    return { from: w.from, to: w.to, eligible: c.eligible, engaged: c.engaged, rate: c.eligible === 0 ? null : c.engaged / c.eligible };
  });

  const notes: string[] = [
    "Eligible members are people with an active or trialing membership on the last day of the period, whether it came from Stripe, a gift code or a manual grant.",
    "Membership history is not stored, only the current status. For past periods a member counts as eligible if their membership had started and is still active or trialing, or was cancelled with its paid period reaching the end of the period. Someone whose status changed more than once can be misplaced.",
    "Event registrations are counted, not attendance, because attendance is not recorded.",
    "Check-ins are counted only as done. Mood, energy and notes are never read, and nothing members wrote is read for any action.",
  ];
  if (config.excludeStaff || config.excludeTestAccounts) {
    notes.push(`Left out, following Analytics Settings: ${[config.excludeStaff ? "staff accounts" : null, config.excludeTestAccounts ? "test accounts" : null].filter(Boolean).join(" and ")}.`);
  }
  let contentNote: string | null = null;
  if (!contentAvailable) {
    contentNote = cov.startDay === null || range.to < (cov.startDay ?? "")
      ? "No visits were collected for these dates, so content views are not available."
      : "Content views come from page detail, which is kept for a limited time, and these dates are older than that.";
  }
  const days = dayCount(range);
  if (days < 7) notes.push("Periods shorter than a week make the rate swing with a few people. Try 30 days.");

  return {
    range, compareRange, timezone: tz, current, previous, weekly, groups, cohorts, cohortMonths: monthStarts(range.to, COHORT_MONTHS),
    content, contentNote, favorites, notes, empty: counts[0].eligible === 0,
  };
}
