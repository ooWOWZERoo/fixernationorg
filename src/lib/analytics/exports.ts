// Turns a report into the rows of a CSV file. The same report objects the
// screens use go in, so an export always matches what was on screen for the
// same dates and filters. Pure.

import { AUTH_LABELS, CHANNEL_LABELS, DEVICE_LABELS, KPI_DEFS, VISITOR_LABELS, SCREEN_LABELS, labelFor } from "./labels";
import type { AcquisitionReport, AudienceReport, BreakdownRow, OverviewReport, PagesReport } from "./reports";
import type { FunnelsReport } from "./funnel-queries";
import type { AttributionRow, CampaignsReport } from "./campaign-reports";
import type { EngagementReport } from "./engagement";

export interface Table {
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const sec = (ms: number, d: number) => (d > 0 ? Math.round(ms / d / 100) / 10 : null);

function breakdownTable(dim: string, label: string, rows: BreakdownRow[], compare: boolean): Table {
  const columns = [
    { key: "name", label },
    { key: "sessions", label: "Visits" },
    { key: "visitors", label: "Visitors" },
    { key: "newVisitors", label: "New visitors" },
    { key: "pageViews", label: "Page views" },
    { key: "engagedRate", label: "Engaged visits (%)" },
    { key: "avgEngagement", label: "Average engagement (seconds)" },
  ];
  if (compare) columns.push({ key: "previousSessions", label: "Visits, comparison period" });
  return {
    columns,
    rows: rows.map((r) => ({
      name: labelFor(dim, r.key), sessions: r.sessions, visitors: r.visitors, newVisitors: r.newVisitors, pageViews: r.pageViews,
      engagedRate: pct(r.engagedSessions, r.sessions), avgEngagement: sec(r.engagedMs, r.sessions), previousSessions: r.previousSessions ?? null,
    })),
  };
}

export const EXPORT_TABLES = {
  overview: ["kpis", "daily"],
  acquisition: ["channels", "sources", "campaigns", "referrers", "landing", "affiliates", "promos", "firstTouch"],
  pages: ["pages", "paths", "clicks"],
  audience: ["countries", "states", "devices", "browsers", "systems", "languages", "screens", "visitorTypes", "signedIn"],
  funnels: ["steps", "channels"],
  campaigns: ["channels", "campaigns", "promos", "email", "affiliates"],
  engagement: ["summary", "weekly", "groups", "cohorts", "content"],
} as const;

export type ExportType = keyof typeof EXPORT_TABLES;

export function isExportable(type: string, table: string): boolean {
  return type in EXPORT_TABLES && (EXPORT_TABLES[type as ExportType] as readonly string[]).includes(table);
}

export function overviewTable(table: string, r: OverviewReport): Table | null {
  if (table === "kpis") {
    return {
      columns: [{ key: "metric", label: "Metric" }, { key: "current", label: "This period" }, { key: "previous", label: "Comparison period" }, { key: "change", label: "Change (%)" }, { key: "state", label: "Status" }, { key: "definition", label: "Definition" }],
      rows: KPI_DEFS.map((d) => {
        const k = r.kpis[d.key as keyof typeof r.kpis];
        const scale = d.format === "percent" ? 100 : 1;
        const out = (v: number | null) => (v === null ? null : Math.round(v * scale * 100) / 100);
        return {
          metric: d.label, current: out(k.current.value), previous: k.previous ? out(k.previous.value) : null,
          change: k.changePct === null ? null : Math.round(k.changePct * 10) / 10,
          state: k.current.state === "unavailable" ? "Not available" : k.current.state === "zero" ? "Zero" : "Counted", definition: d.description,
        };
      }),
    };
  }
  if (table === "daily") {
    return {
      columns: [{ key: "day", label: "Day" }, { key: "sessions", label: "Visits" }, { key: "visitors", label: "Visitors" }, { key: "pageViews", label: "Page views" }, { key: "engagedSessions", label: "Engaged visits" }],
      rows: r.series.map((p) => ({ ...p })),
    };
  }
  return null;
}

export function acquisitionTable(table: string, r: AcquisitionReport): Table | null {
  const compare = r.compareRange !== null;
  const map: Record<string, [string, string, BreakdownRow[] | null]> = {
    channels: ["channel", "Channel", r.channels],
    sources: ["sourceMedium", "Source / medium", r.sources],
    campaigns: ["campaign", "Campaign", r.campaigns],
    referrers: ["referrer", "Referring website", r.referrers],
    landing: ["landing", "Landing page", r.landingPages],
    affiliates: ["affiliate", "Affiliate code", r.affiliates],
    promos: ["promo", "Promo code", r.promos],
  };
  if (map[table]) {
    const [dim, label, rows] = map[table];
    return rows ? breakdownTable(dim, label, rows, compare) : null;
  }
  if (table === "firstTouch") {
    if (!r.firstTouchChannels) return null;
    return {
      columns: [{ key: "name", label: "Channel (first touch)" }, { key: "visitors", label: "New visitors" }],
      rows: r.firstTouchChannels.map((x) => ({ name: labelFor("channel", x.key), visitors: x.visitors })),
    };
  }
  return null;
}

export function pagesTable(table: string, r: PagesReport): Table | null {
  if (table === "pages") {
    return {
      columns: [
        { key: "page", label: "Page" }, { key: "views", label: "Views" }, { key: "visitors", label: "Visitors" },
        { key: "avgEngagement", label: "Average engagement (seconds)" }, { key: "scroll50", label: "Reached 50% (%)" }, { key: "scroll100", label: "Reached 100% (%)" },
        { key: "ctaClicks", label: "Call-to-action clicks" }, { key: "downloads", label: "Downloads" }, { key: "outbound", label: "Outside link clicks" },
        { key: "entrances", label: "Landed here" }, { key: "exits", label: "Left from here" },
        { key: "lcp", label: "Loading speed LCP, 75th percentile (ms)" }, { key: "inp", label: "Responsiveness INP, 75th percentile, approximate (ms)" }, { key: "cls", label: "Layout shift CLS, 75th percentile" }, { key: "samples", label: "Speed samples" },
      ],
      rows: r.pages.map((p) => ({
        page: p.content ? `${p.path} (${p.content})` : p.path, views: p.views, visitors: p.visitors,
        avgEngagement: sec(p.engagedMs, p.views), scroll50: pct(p.scroll50, p.views), scroll100: pct(p.scroll100, p.views),
        ctaClicks: p.ctaClicks, downloads: p.downloads, outbound: p.outbound, entrances: p.entrances, exits: p.exits,
        lcp: p.lcpP75, inp: p.inpP75, cls: p.clsP75, samples: p.vitalsSamples,
      })),
    };
  }
  if (table === "paths") return { columns: [{ key: "from", label: "From page" }, { key: "to", label: "To page" }, { key: "count", label: "Times" }], rows: r.paths.map((p) => ({ ...p })) };
  if (table === "clicks") {
    const names: Record<string, string> = { cta_click: "Call to action", file_download: "Download", outbound_click: "Outside link" };
    return { columns: [{ key: "kind", label: "Type" }, { key: "detail", label: "Detail" }, { key: "count", label: "Clicks" }], rows: r.clicks.map((c) => ({ kind: names[c.name] ?? c.name, detail: c.detail, count: c.count })) };
  }
  return null;
}

export function audienceTable(table: string, r: AudienceReport): Table | null {
  const map: Record<string, [string, string, BreakdownRow[] | null]> = {
    countries: ["country", "Country", r.countries], devices: ["device", "Device", r.devices], browsers: ["browser", "Browser", r.browsers],
    systems: ["os", "Operating system", r.systems], languages: ["language", "Language", r.languages], screens: ["screen", "Screen size", r.screens],
    visitorTypes: ["visitorType", "Visitors", r.visitorTypes], signedIn: ["auth", "Signed in", r.auth],
  };
  if (map[table]) {
    const [dim, label, rows] = map[table];
    return rows ? breakdownTable(dim, label, rows, false) : null;
  }
  if (table === "states") {
    if (!r.states) return null;
    return {
      columns: [{ key: "region", label: "State" }, { key: "visitors", label: "Visitors" }, { key: "sessions", label: "Visits" }, { key: "engagedRate", label: "Engaged visits (%)" }, { key: "previous", label: "Visitors, comparison period" }, { key: "change", label: "Change (%)" }, { key: "affiliates", label: "Active affiliates" }],
      rows: r.states.map((s) => ({ region: s.region, visitors: s.visitors, sessions: s.sessions, engagedRate: s.engagedRate === null ? null : Math.round(s.engagedRate * 1000) / 10, previous: s.previousVisitors, change: s.changePct === null ? null : Math.round(s.changePct * 10) / 10, affiliates: s.activeAffiliates })),
    };
  }
  return null;
}

const asPct = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 10);
const dollars = (c: number | null) => (c === null ? null : Math.round(c) / 100);

export function funnelsTable(table: string, r: FunnelsReport): Table | null {
  if (table === "steps") {
    return {
      columns: [
        { key: "funnel", label: "Funnel" }, { key: "step", label: "Step" }, { key: "count", label: "People" },
        { key: "previous", label: "People, comparison period" }, { key: "fromPrevious", label: "From the step before (%)" },
        { key: "fromStart", label: "From the first step (%)" }, { key: "lost", label: "Lost since the step before" },
        { key: "records", label: "Real records for the dates" }, { key: "tracked", label: "Recorded for tracked visitors" }, { key: "note", label: "Note" },
      ],
      rows: r.funnels.flatMap((f) => f.steps.map((s) => ({
        funnel: f.label, step: s.label, count: s.count.value, previous: s.previous ? s.previous.value : null,
        fromPrevious: asPct(s.rateFromPrevious), fromStart: asPct(s.rateFromStart), lost: s.lost,
        records: s.sourceTotal, tracked: s.trackedTotal, note: s.note ?? "",
      }))),
    };
  }
  if (table === "channels") {
    const rows = r.funnels.flatMap((f) => (f.byChannel ?? []).map((c) => ({
      funnel: f.label, channel: labelFor("channel", c.channel), entered: c.entered, completed: c.completed,
      rate: c.entered > 0 ? asPct(c.completed / c.entered) : null,
    })));
    if (rows.length === 0) return null;
    return {
      columns: [{ key: "funnel", label: "Funnel" }, { key: "channel", label: "Channel of first visit" }, { key: "entered", label: "Visitors" }, { key: "completed", label: "Finished" }, { key: "rate", label: "Finished (%)" }],
      rows,
    };
  }
  return null;
}

function attributionTable(label: string, dim: string, rows: AttributionRow[]): Table {
  return {
    columns: [
      { key: "name", label }, { key: "visits", label: "Visits" }, { key: "visitors", label: "Visitors" },
      { key: "accounts", label: "Accounts created" }, { key: "memberships", label: "Memberships started" }, { key: "payments", label: "First payments" },
      { key: "revenue", label: "First-payment revenue (USD)" }, { key: "regRate", label: "Accounts per 100 visitors" }, { key: "memRate", label: "Memberships per 100 visitors" },
    ],
    rows: rows.map((x) => ({
      name: labelFor(dim, x.key), visits: x.visits, visitors: x.visitors, accounts: x.registrations, memberships: x.memberships,
      payments: x.firstPayments, revenue: dollars(x.revenueCents), regRate: x.registrationRate, memRate: x.membershipRate,
    })),
  };
}

export function campaignsTable(table: string, r: CampaignsReport): Table | null {
  if (table === "channels") return r.channels ? attributionTable("Channel", "channel", r.channels) : null;
  if (table === "campaigns") return r.campaigns ? attributionTable("Campaign", "campaign", r.campaigns) : null;
  if (table === "promos") return r.promoCodes ? attributionTable("Promo code", "promo", r.promoCodes) : null;
  if (table === "email") {
    return {
      columns: [
        { key: "name", label: "Email campaign" }, { key: "sentAt", label: "Sent" }, { key: "tag", label: "Matching utm_campaign" },
        { key: "sent", label: "Sent to" }, { key: "delivered", label: "Delivered" }, { key: "opened", label: "Opened" }, { key: "clicked", label: "Clicked" },
        { key: "unsubscribed", label: "Unsubscribed" }, { key: "siteVisits", label: "Website visits with the tag" }, { key: "siteRegistrations", label: "Accounts created" }, { key: "siteMemberships", label: "Memberships started" },
      ],
      rows: r.emailCampaigns.map((c) => ({ ...c })),
    };
  }
  if (table === "affiliates") {
    return {
      columns: [
        { key: "code", label: "Referral code" }, { key: "name", label: "Name" }, { key: "visits", label: "Visits with the code" }, { key: "visitors", label: "Visitors" },
        { key: "referrals", label: "Referral records created" }, { key: "tracked", label: "Accounts from tracked visits" }, { key: "memberships", label: "Memberships from tracked visits" },
        { key: "pending", label: "Commission pending (USD)" }, { key: "approved", label: "Commission approved (USD)" }, { key: "paid", label: "Commission paid (USD)" }, { key: "reversed", label: "Commission reversed (USD)" },
      ],
      rows: r.affiliates.map((a) => ({
        code: a.code, name: a.name ?? "", visits: a.visits, visitors: a.visitors, referrals: a.referrals, tracked: a.trackedRegistrations,
        memberships: a.trackedMemberships, pending: dollars(a.commissionPendingCents), approved: dollars(a.commissionApprovedCents),
        paid: dollars(a.commissionPaidCents), reversed: dollars(a.commissionReversedCents),
      })),
    };
  }
  return null;
}

export function engagementTable(table: string, r: EngagementReport): Table | null {
  if (table === "summary") {
    const row = (label: string, c: number | null, p: number | null | undefined) => ({ metric: label, current: c, previous: p ?? null });
    return {
      columns: [{ key: "metric", label: "Metric" }, { key: "current", label: "This period" }, { key: "previous", label: "Comparison period" }],
      rows: [
        row("Eligible members", r.current.eligible.value, r.previous?.eligible.value),
        row("Engaged members", r.current.engaged.value, r.previous?.engaged.value),
        row("Member Engagement Rate (%)", asPct(r.current.rate.value), r.previous ? asPct(r.previous.rate.value) : null),
        row("Members with no counted activity", r.current.notEngaged.value, r.previous?.notEngaged.value),
      ],
    };
  }
  if (table === "weekly") {
    return {
      columns: [{ key: "from", label: "Week starting" }, { key: "to", label: "Through" }, { key: "eligible", label: "Eligible members" }, { key: "engaged", label: "Engaged members" }, { key: "rate", label: "Rate (%)" }],
      rows: r.weekly.map((w) => ({ ...w, rate: asPct(w.rate) })),
    };
  }
  if (table === "groups") {
    return { columns: [{ key: "label", label: "Action" }, { key: "members", label: "Members who did it" }, { key: "actions", label: "Times done" }], rows: r.groups.map((g) => ({ ...g })) };
  }
  if (table === "cohorts") {
    const columns = [{ key: "month", label: "Memberships started" }, { key: "size", label: "Members" }, ...r.cohortMonths.map((m, i) => ({ key: `m${i}`, label: `Active in ${m.slice(0, 7)} (%)` }))];
    return {
      columns,
      rows: r.cohorts.map((c, idx) => {
        const row: Record<string, unknown> = { month: c.month.slice(0, 7), size: c.size };
        c.cells.forEach((cell, k) => { row[`m${idx + k}`] = cell ? asPct(cell.rate) : null; });
        return row;
      }),
    };
  }
  if (table === "content") {
    if (!r.content) return null;
    return { columns: [{ key: "route", label: "Section" }, { key: "slug", label: "Content" }, { key: "views", label: "Views" }, { key: "visitors", label: "Visitors" }], rows: r.content.map((c) => ({ ...c })) };
  }
  return null;
}

export { AUTH_LABELS, CHANNEL_LABELS, DEVICE_LABELS, VISITOR_LABELS, SCREEN_LABELS };
