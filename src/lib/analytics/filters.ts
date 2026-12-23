// Report filters and the query string they travel in. Every value is checked
// against a fixed list or a strict shape before it can reach a SQL parameter.
// Pure.

import { MAX_CUSTOM_DAYS, previousPeriod, previousYear, resolveRange, type Compare, type LocalRange, type Preset, PRESETS } from "./ranges";

export const CHANNELS = ["direct", "organic_search", "paid_search", "organic_social", "paid_social", "email", "affiliate", "referral", "other_campaign"] as const;
export const DEVICES = ["desktop", "mobile", "tablet"] as const;
export const AUTH_STATES = ["guest", "signed_in", "member"] as const;
export const VISITOR_TYPES = ["new", "returning"] as const;
const PATH_SHAPE = /^\/[A-Za-z0-9/_\[\]\-.]{0,119}$/;
const LABEL_SHAPE = /^[a-z0-9][a-z0-9 _.\-+%]{0,59}$/;

export interface ReportFilters {
  channel?: (typeof CHANNELS)[number];
  device?: (typeof DEVICES)[number];
  country?: string;
  region?: string;
  visitor?: (typeof VISITOR_TYPES)[number];
  auth?: (typeof AUTH_STATES)[number];
  landing?: string;
  campaign?: string;
  source?: string;
}

export const FILTER_LABELS: Record<keyof ReportFilters, string> = {
  channel: "Channel",
  device: "Device",
  country: "Country",
  region: "State",
  visitor: "Visitors",
  auth: "Signed in",
  landing: "Landing page",
  campaign: "Campaign",
  source: "Source",
};

function one(v: unknown): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s.length > 0 ? s : undefined;
}

function pick<T extends string>(v: unknown, allowed: readonly T[]): T | undefined {
  const s = one(v);
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : undefined;
}

export function parseFilters(q: Record<string, unknown>): ReportFilters {
  const f: ReportFilters = {};
  const channel = pick(q.channel, CHANNELS);
  if (channel) f.channel = channel;
  const device = pick(q.device, DEVICES);
  if (device) f.device = device;
  const visitor = pick(q.visitor, VISITOR_TYPES);
  if (visitor) f.visitor = visitor;
  const auth = pick(q.auth, AUTH_STATES);
  if (auth) f.auth = auth;
  const country = one(q.country)?.toUpperCase();
  if (country && /^[A-Z]{2}$/.test(country)) f.country = country;
  const region = one(q.region)?.toUpperCase();
  if (region && /^[A-Z0-9]{1,3}$/.test(region)) f.region = region;
  const landing = one(q.landing);
  if (landing && PATH_SHAPE.test(landing)) f.landing = landing;
  const campaign = one(q.campaign)?.toLowerCase();
  if (campaign && LABEL_SHAPE.test(campaign)) f.campaign = campaign;
  const source = one(q.source)?.toLowerCase();
  if (source && LABEL_SHAPE.test(source)) f.source = source;
  return f;
}

export function hasFilters(f: ReportFilters): boolean {
  return Object.keys(f).length > 0;
}

export interface ReportQuery {
  preset: Preset;
  range: LocalRange;
  compare: Compare;
  compareRange: LocalRange | null;
  filters: ReportFilters;
  page: number;
  pageSize: number;
  sort: string | null;
  dir: "asc" | "desc";
  search: string;
}

export const PAGE_SIZES = [10, 25, 50, 100] as const;

export function parseReportQuery(q: Record<string, unknown>, tz: string, now: Date): ReportQuery {
  const presetIn = one(q.preset);
  const preset = (PRESETS.some((p) => p.value === presetIn) ? presetIn : "last30") as Preset;
  const range = resolveRange(preset, tz, now, { from: one(q.from), to: one(q.to) });
  const cmpIn = one(q.compare);
  const compare: Compare = cmpIn === "year" ? "year" : cmpIn === "none" ? "none" : "previous";
  const compareRange = compare === "none" ? null : compare === "year" ? previousYear(range) : previousPeriod(range);
  const pageNum = Number.parseInt(one(q.page) ?? "1", 10);
  const sizeNum = Number.parseInt(one(q.pageSize) ?? "25", 10);
  const sortIn = one(q.sort);
  return {
    preset,
    range,
    compare,
    compareRange,
    filters: parseFilters(q),
    page: Number.isFinite(pageNum) && pageNum > 0 ? Math.min(pageNum, 10_000) : 1,
    pageSize: (PAGE_SIZES as readonly number[]).includes(sizeNum) ? sizeNum : 25,
    sort: sortIn && /^[a-zA-Z]{1,30}$/.test(sortIn) ? sortIn : null,
    dir: one(q.dir) === "asc" ? "asc" : "desc",
    search: (one(q.q) ?? "").slice(0, 60).trim(),
  };
}

/** Turn the current choices back into a query string, omitting defaults. */
export function toQueryString(r: Partial<ReportQuery>): string {
  const p = new URLSearchParams();
  if (r.preset && r.preset !== "last30") p.set("preset", r.preset);
  if (r.preset === "custom" && r.range) { p.set("from", r.range.from); p.set("to", r.range.to); }
  if (r.compare && r.compare !== "previous") p.set("compare", r.compare);
  for (const [k, v] of Object.entries(r.filters ?? {})) if (v) p.set(k, String(v));
  if (r.page && r.page > 1) p.set("page", String(r.page));
  if (r.pageSize && r.pageSize !== 25) p.set("pageSize", String(r.pageSize));
  if (r.sort) { p.set("sort", r.sort); p.set("dir", r.dir ?? "desc"); }
  if (r.search) p.set("q", r.search);
  return p.toString();
}

export { MAX_CUSTOM_DAYS };
