// Turns a report into the rows of a CSV file. The same report objects the
// screens use go in, so an export always matches what was on screen for the
// same dates and filters. Pure.

import { AUTH_LABELS, CHANNEL_LABELS, DEVICE_LABELS, KPI_DEFS, VISITOR_LABELS, SCREEN_LABELS, labelFor } from "./labels";
import type { AcquisitionReport, AudienceReport, BreakdownRow, OverviewReport, PagesReport } from "./reports";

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

export { AUTH_LABELS, CHANNEL_LABELS, DEVICE_LABELS, VISITOR_LABELS, SCREEN_LABELS };
