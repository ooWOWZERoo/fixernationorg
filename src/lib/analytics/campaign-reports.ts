// Campaign and Affiliate Performance (Phase 3). Read only.
//
// Three views, each labelled for what it is:
//  - Conversions by channel and by website campaign: visits from the visit
//    records, and outcomes (accounts, memberships, first payments) attributed
//    to the visit they happened in. This is last touch: the credit goes to the
//    visit that was open when the outcome happened.
//  - Email campaigns: what the existing campaign records say (sent, opened,
//    clicked), next to website visits that carry a matching utm_campaign tag.
//  - Affiliates and ambassadors: referral records and commission records from
//    their own tables, next to the traffic that arrived with their code.
//
// Nothing here decides credit. Affiliate attribution and commissions follow the
// Affiliates and Commissions records, which Insights only reads.
//
// Cost: no marketing spend is recorded anywhere in Fixer Nation, so every cost
// metric is "not available". It is never estimated and never shown as zero.

import { Prisma } from "@prisma/client";
import type { AnalyticsConfig } from "./config";
import type { ReportFilters } from "./filters";
import { loadOutcomeCoverage, type OutcomeCoverage } from "./funnel-queries";
import { rangeBounds, type LocalRange } from "./ranges";
import { andAll, iso, loadCoverage, num, rangeInfo, sessionConds, type Db, type RangeInfo } from "./reports";

/** What each attribution table is grouped by. Fixed list, so nothing from a request reaches SQL text. */
const DIMENSION_COLUMN = {
  channel: Prisma.raw(`coalesce(s."channel", 'direct')`),
  campaign: Prisma.raw(`s."campaign"`),
  refCode: Prisma.raw(`lower(s."refCode")`),
  promoCode: Prisma.raw(`lower(s."promoCode")`),
} as const;
export type AttributionDim = keyof typeof DIMENSION_COLUMN;

const NOT_NULL = new Set<AttributionDim>(["campaign", "refCode", "promoCode"]);

export interface AttributionRow {
  key: string;
  visits: number;
  visitors: number;
  engagedSessions: number;
  /** Null when outcomes were not being recorded for these dates. */
  registrations: number | null;
  memberships: number | null;
  firstPayments: number | null;
  revenueCents: number | null;
  /** Accounts created per 100 visitors, or null. */
  registrationRate: number | null;
  /** Memberships started per 100 visitors, or null. */
  membershipRate: number | null;
}

export interface OutcomeAvailability {
  available: boolean;
  note: string | null;
}

/** Can outcomes be attributed for these dates? Pure. */
export function outcomeAvailability(range: LocalRange, outcomes: OutcomeCoverage): OutcomeAvailability {
  if (!outcomes.startDay) return { available: false, note: "Outcomes (accounts, memberships, payments) have not started being recorded, so conversions are not shown." };
  if (range.to < outcomes.startDay) return { available: false, note: `Outcomes have been recorded only since ${outcomes.startDay}, which is after these dates.` };
  if (range.from < outcomes.startDay) return { available: true, note: `Conversions have been recorded only since ${outcomes.startDay}. Earlier days in this period show visits but no conversions.` };
  return { available: true, note: null };
}

export function ratePer100(part: number | null, visitors: number): number | null {
  if (part === null || visitors <= 0) return null;
  return Math.round((part / visitors) * 1000) / 10;
}

export async function attributionRows(
  db: Db, dim: AttributionDim, range: LocalRange, tz: string, f: ReportFilters, outcomes: OutcomeAvailability, limit = 200,
): Promise<AttributionRow[]> {
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const col = DIMENSION_COLUMN[dim];
  const notNull = NOT_NULL.has(dim) ? Prisma.sql`AND ${col} IS NOT NULL` : Prisma.empty;

  const visits = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT ${col} AS key, count(*)::int AS visits, count(DISTINCT s."visitorId")::int AS visitors,
           count(*) FILTER (WHERE s."engagedMs" >= 10000 OR s."pageCount" >= 2)::int AS engaged
      FROM "AnalyticsSession" s
     WHERE s."startedAt" >= ${a}::timestamp AND s."startedAt" < ${b}::timestamp ${notNull} ${andAll(sessionConds(f))}
     GROUP BY 1 ORDER BY visits DESC LIMIT ${limit}`);

  const results = new Map<string, { reg: number; mem: number; paid: number; cents: number }>();
  if (outcomes.available) {
    const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT ${col} AS key,
             count(*) FILTER (WHERE e."name" = 'registration_completed')::int AS reg,
             count(*) FILTER (WHERE e."name" = 'membership_activated')::int AS mem,
             count(*) FILTER (WHERE e."name" = 'purchase_completed')::int AS paid,
             coalesce(sum((e."props"->>'amountCents')::numeric) FILTER (WHERE e."name" = 'purchase_completed' AND e."props"->>'currency' = 'usd'), 0) AS cents
        FROM "AnalyticsEvent" e JOIN "AnalyticsSession" s ON s."id" = e."sessionId"
       WHERE e."name" IN ('registration_completed', 'membership_activated', 'purchase_completed')
         AND e."occurredAt" >= ${a}::timestamp AND e."occurredAt" < ${b}::timestamp ${notNull} ${andAll(sessionConds(f))}
       GROUP BY 1`);
    for (const r of rows) results.set(String(r.key), { reg: num(r.reg), mem: num(r.mem), paid: num(r.paid), cents: num(r.cents) });
  }

  const seen = new Set<string>();
  const out: AttributionRow[] = [];
  for (const v of visits) {
    const key = String(v.key);
    seen.add(key);
    const r = results.get(key);
    const visitors = num(v.visitors);
    out.push({
      key, visits: num(v.visits), visitors, engagedSessions: num(v.engaged),
      registrations: outcomes.available ? (r?.reg ?? 0) : null,
      memberships: outcomes.available ? (r?.mem ?? 0) : null,
      firstPayments: outcomes.available ? (r?.paid ?? 0) : null,
      revenueCents: outcomes.available ? (r?.cents ?? 0) : null,
      registrationRate: ratePer100(outcomes.available ? (r?.reg ?? 0) : null, visitors),
      membershipRate: ratePer100(outcomes.available ? (r?.mem ?? 0) : null, visitors),
    });
  }
  // Outcomes whose visit started before the dates still count where they happened.
  for (const [key, r] of results) {
    if (seen.has(key)) continue;
    out.push({
      key, visits: 0, visitors: 0, engagedSessions: 0, registrations: r.reg, memberships: r.mem, firstPayments: r.paid,
      revenueCents: r.cents, registrationRate: null, membershipRate: null,
    });
  }
  return out;
}

// ── Email campaigns ─────────────────────────────────────────────────────────

export interface EmailCampaignRow {
  id: string;
  name: string;
  sentAt: string;
  /** The tag a link would carry for this campaign, built from its name. Staff can type a different tag, so a match is a guess. */
  tag: string;
  sent: number | null;
  delivered: number | null;
  opened: number | null;
  clicked: number | null;
  unsubscribed: number | null;
  /** Website visits that arrived with a utm_campaign equal to the tag, or null if none were seen. */
  siteVisits: number | null;
  siteRegistrations: number | null;
  siteMemberships: number | null;
}

export function campaignTag(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

export async function emailCampaignRows(
  db: Db, range: LocalRange, tz: string, websiteCampaigns: AttributionRow[],
): Promise<EmailCampaignRow[]> {
  const { start, end } = rangeBounds(range, tz);
  const rows = await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT c."id", c."name", c."sentAt", m."totalSent", m."totalDelivered", m."totalOpened", m."totalClicked", m."totalUnsubscribed"
      FROM "Campaign" c LEFT JOIN "CampaignMetric" m ON m."campaignId" = c."id"
     WHERE c."channelType"::text = 'EMAIL' AND c."sentAt" >= ${iso(start)}::timestamp AND c."sentAt" < ${iso(end)}::timestamp
     ORDER BY c."sentAt" DESC LIMIT 200`);
  const byTag = new Map(websiteCampaigns.map((r) => [r.key, r]));
  return rows.map((r) => {
    const name = String(r.name);
    const tag = campaignTag(name);
    const site = tag ? byTag.get(tag) : undefined;
    const has = r.totalSent !== null && r.totalSent !== undefined;
    return {
      id: String(r.id), name, sentAt: new Date(r.sentAt as Date).toISOString(), tag,
      sent: has ? num(r.totalSent) : null, delivered: has ? num(r.totalDelivered) : null, opened: has ? num(r.totalOpened) : null,
      clicked: has ? num(r.totalClicked) : null, unsubscribed: has ? num(r.totalUnsubscribed) : null,
      siteVisits: site ? site.visits : null, siteRegistrations: site ? site.registrations : null, siteMemberships: site ? site.memberships : null,
    };
  });
}

// ── Affiliates and ambassadors ──────────────────────────────────────────────

export interface AffiliateRow {
  code: string;
  name: string | null;
  /** Traffic that arrived with the code. */
  visits: number;
  visitors: number;
  /** Referral records created in the dates (an account created with this code). */
  referrals: number;
  /** Insights-attributed conversions from visits that carried the code. These are traffic, not credit. */
  trackedRegistrations: number | null;
  trackedMemberships: number | null;
  trackedRevenueCents: number | null;
  /** Commission records created in the dates, US dollars. */
  commissionPendingCents: number;
  commissionApprovedCents: number;
  commissionPaidCents: number;
  commissionReversedCents: number;
}

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

export async function affiliateRows(
  db: Db, range: LocalRange, tz: string, refTraffic: AttributionRow[],
): Promise<AffiliateRow[]> {
  const { start, end } = rangeBounds(range, tz);
  const a = iso(start);
  const b = iso(end);
  const [referrals, commissions, profiles] = await Promise.all([
    db.$queryRaw<{ code: string; n: number }[]>(Prisma.sql`
      SELECT lower(r."referralCode") AS code, count(*)::int AS n FROM "Referral" r
       WHERE r."createdAt" >= ${a}::timestamp AND r."createdAt" < ${b}::timestamp GROUP BY 1`),
    db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT lower(ap."referralCode") AS code,
             coalesce(sum(l."commissionAmount") FILTER (WHERE l."status"::text IN ('PENDING', 'ON_HOLD')), 0) AS pending,
             coalesce(sum(l."commissionAmount") FILTER (WHERE l."status"::text = 'APPROVED'), 0) AS approved,
             coalesce(sum(l."commissionAmount") FILTER (WHERE l."status"::text = 'PAID'), 0) AS paid,
             coalesce(sum(l."commissionAmount") FILTER (WHERE l."status"::text = 'REVERSED'), 0) AS reversed
        FROM "CommissionLedger" l
        JOIN "AffiliateAssignment" aa ON aa."id" = l."affiliateId"
        JOIN "AmbassadorProfile" ap ON ap."userId" = aa."userId"
       WHERE l."createdAt" >= ${a}::timestamp AND l."createdAt" < ${b}::timestamp AND lower(l."currency") = 'usd'
       GROUP BY 1`),
    db.$queryRaw<{ code: string; name: string | null }[]>(Prisma.sql`
      SELECT lower(ap."referralCode") AS code, u."name" AS name
        FROM "AmbassadorProfile" ap JOIN "User" u ON u."id" = ap."userId"`),
  ]);
  const names = new Map(profiles.map((p) => [p.code, p.name]));
  const rows = new Map<string, AffiliateRow>();
  const row = (code: string): AffiliateRow => {
    let r = rows.get(code);
    if (!r) {
      r = {
        code, name: names.get(code) ?? null, visits: 0, visitors: 0, referrals: 0,
        trackedRegistrations: null, trackedMemberships: null, trackedRevenueCents: null,
        commissionPendingCents: 0, commissionApprovedCents: 0, commissionPaidCents: 0, commissionReversedCents: 0,
      };
      rows.set(code, r);
    }
    return r;
  };
  for (const t of refTraffic) {
    const r = row(t.key);
    r.visits = t.visits; r.visitors = t.visitors;
    r.trackedRegistrations = t.registrations; r.trackedMemberships = t.memberships; r.trackedRevenueCents = t.revenueCents;
  }
  for (const x of referrals) row(x.code).referrals = num(x.n);
  for (const c of commissions) {
    const r = row(String(c.code));
    r.commissionPendingCents = cents(c.pending); r.commissionApprovedCents = cents(c.approved);
    r.commissionPaidCents = cents(c.paid); r.commissionReversedCents = cents(c.reversed);
  }
  return [...rows.values()].sort((x, y) => y.visits - x.visits || y.referrals - x.referrals).slice(0, 200);
}

// ── The report ──────────────────────────────────────────────────────────────

export interface CampaignsReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  info: RangeInfo;
  compareInfo: RangeInfo | null;
  filtersApplied: boolean;
  outcomesNote: string | null;
  outcomesAvailable: boolean;
  channels: AttributionRow[] | null;
  previousChannels: AttributionRow[] | null;
  campaigns: AttributionRow[] | null;
  promoCodes: AttributionRow[] | null;
  emailCampaigns: EmailCampaignRow[];
  affiliates: AffiliateRow[];
  notes: string[];
}

export async function campaignsReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, f: ReportFilters, now: Date,
): Promise<CampaignsReport> {
  const tz = config.reportingTimezone;
  const filtersApplied = Object.keys(f).length > 0;
  const cov = await loadCoverage(db, config, now);
  const info = rangeInfo(range, cov, filtersApplied);
  const cInfo = compareRange ? rangeInfo(compareRange, cov, filtersApplied) : null;
  const live = info.source === "live";
  const coverage = await loadOutcomeCoverage(db, tz);
  const outcomes = outcomeAvailability(range, coverage);

  const [channels, previousChannels, campaigns, promoCodes, refTraffic] = live
    ? await Promise.all([
        attributionRows(db, "channel", range, tz, f, outcomes),
        compareRange && cInfo?.source === "live"
          ? attributionRows(db, "channel", compareRange, tz, f, outcomeAvailability(compareRange, coverage))
          : Promise.resolve(null),
        attributionRows(db, "campaign", range, tz, f, outcomes),
        attributionRows(db, "promoCode", range, tz, f, outcomes),
        attributionRows(db, "refCode", range, tz, f, outcomes),
      ])
    : [null, null, null, null, [] as AttributionRow[]];

  const [emailCampaigns, affiliates] = await Promise.all([
    emailCampaignRows(db, range, tz, campaigns ?? []),
    affiliateRows(db, range, tz, refTraffic ?? []),
  ]);

  const notes: string[] = [];
  if (info.note) notes.push(info.note);
  if (outcomes.note) notes.push(outcomes.note);
  notes.push("Conversions are credited to the visit that was open when they happened (last touch). A person who first came through one channel and signed up days later through another is credited to the second.");
  notes.push("Cost per signup and cost per membership are not available: no marketing spend is recorded in Fixer Nation, and Insights does not estimate it.");
  notes.push("Referral codes here show traffic and recorded referrals. They are not credit. Commissions follow the Affiliates and Commissions records, which Insights only reads.");
  if (filtersApplied) notes.push("Email campaign sends, referral records and commissions are not filtered by visit details, so they stay the same while a filter is on.");
  return {
    range, compareRange, timezone: tz, info, compareInfo: cInfo, filtersApplied,
    outcomesNote: outcomes.note, outcomesAvailable: outcomes.available,
    channels, previousChannels, campaigns, promoCodes, emailCampaigns, affiliates, notes,
  };
}
