// Fixer Nation Insights settings. Stored as rows in the existing Setting table
// under the "analytics." prefix. Pure: parsing and clamping only, no database.
// Every value is held inside a safe range, so a bad row can never switch the
// system into an unsafe state.

// ── IP address helpers used by the settings parser ─────────────────────────
// Defined here (not in ip.ts) so this file stays free of imports and runs
// under plain `node --test`. Request-time helpers are in ip.ts.

const V4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const V6_CHARS = /^[0-9a-f:.]+$/i;

export const MAX_EXCLUDED_IPS = 50;

/**
 * One clean, comparable address, or null when the text is not an IP address.
 * IPv6 is written in its shortest lowercase form; an IPv4 address carried
 * inside IPv6 ("::ffff:203.0.113.5") becomes the plain IPv4 address.
 */
export function normalizeIp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (s.length === 0 || s.length > 45) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
  if (mapped) s = mapped[1];
  if (V4.test(s)) return s;
  if (!s.includes(":") || !V6_CHARS.test(s)) return null;
  try {
    const host = new URL(`http://[${s}]/`).hostname; // "[2001:db8::1]"
    return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : null;
  } catch {
    return null;
  }
}

/** A clean, de-duplicated, comma separated list. Anything that is not an IP address is dropped. */
export function cleanIpList(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\s]+/)) {
    const ip = normalizeIp(part);
    if (ip) seen.add(ip);
    if (seen.size >= MAX_EXCLUDED_IPS) break;
  }
  return [...seen].join(",");
}

export const SETTING_PREFIX = "analytics.";

export interface AnalyticsConfig {
  /** Master switch. Off until a Super Admin turns it on. */
  enabled: boolean;
  /** Live visitor reporting. Needs `enabled` too. */
  realtimeEnabled: boolean;
  heartbeatSeconds: number;
  activeWindowSeconds: number;
  sessionInactivityMinutes: number;
  eventRetentionDays: number;
  sessionRetentionDays: number;
  excludeStaff: boolean;
  excludeTestAccounts: boolean;
  botFiltering: boolean;
  /** IANA timezone used for reporting dates. */
  reportingTimezone: string;
  /** Rough expectation, used only to judge whether a quiet stretch is normal. */
  expectedDailyVisitors: number;
  /** Live regions with fewer visitors than this are grouped as "Other". */
  minCellSize: number;
  /** Comma separated addresses that get the weekly summary. Empty means no summary is sent. */
  weeklySummaryRecipients: string;
  /** Store the visitor's IP address and city with each new visit (only for people who allowed analytics). Off until a Super Admin turns it on. */
  collectIpAddress: boolean;
  /** Stored IP addresses are erased after this many days. The visit record itself stays. */
  ipRetentionDays: number;
  /** Comma separated IP addresses whose visits are never counted (office, home, staff). Compared in memory, never stored. */
  excludedIpAddresses: string;
}

export const DEFAULT_CONFIG: AnalyticsConfig = {
  enabled: false,
  realtimeEnabled: true,
  heartbeatSeconds: 30,
  activeWindowSeconds: 90,
  sessionInactivityMinutes: 30,
  eventRetentionDays: 90,
  sessionRetentionDays: 395,
  excludeStaff: true,
  excludeTestAccounts: true,
  botFiltering: true,
  reportingTimezone: "America/New_York",
  expectedDailyVisitors: 30,
  minCellSize: 3,
  weeklySummaryRecipients: "",
  collectIpAddress: false,
  ipRetentionDays: 30,
  excludedIpAddresses: "",
};

export const LIMITS = {
  heartbeatSeconds: { min: 15, max: 120 },
  activeWindowSeconds: { min: 45, max: 300 },
  sessionInactivityMinutes: { min: 5, max: 120 },
  eventRetentionDays: { min: 7, max: 730 },
  sessionRetentionDays: { min: 30, max: 1095 },
  expectedDailyVisitors: { min: 1, max: 1_000_000 },
  minCellSize: { min: 1, max: 50 },
  ipRetentionDays: { min: 1, max: 395 },
} as const;

type NumericKey = keyof typeof LIMITS;

function clampInt(raw: unknown, key: NumericKey): number {
  const { min, max } = LIMITS[key];
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return DEFAULT_CONFIG[key];
  return Math.min(max, Math.max(min, Math.round(n)));
}

function bool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return fallback;
}

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const MAX_SUMMARY_RECIPIENTS = 10;
const EMAIL_SHAPE = /^[^\s@,;<>()]{1,64}@[^\s@,;<>()]{1,255}\.[^\s@,;<>()]{2,24}$/;

/** A clean, lowercase, de-duplicated, comma separated list. Anything that does not look like an address is dropped. */
export function cleanRecipients(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\s]+/)) {
    const e = part.trim().toLowerCase();
    if (e && e.length <= 254 && EMAIL_SHAPE.test(e)) seen.add(e);
    if (seen.size >= MAX_SUMMARY_RECIPIENTS) break;
  }
  return [...seen].join(",");
}

/** Build a config from a flat key/value map (keys without the prefix). */
export function parseConfig(values: Record<string, unknown>): AnalyticsConfig {
  const c: AnalyticsConfig = {
    enabled: bool(values.enabled, DEFAULT_CONFIG.enabled),
    realtimeEnabled: bool(values.realtimeEnabled, DEFAULT_CONFIG.realtimeEnabled),
    heartbeatSeconds: clampInt(values.heartbeatSeconds, "heartbeatSeconds"),
    activeWindowSeconds: clampInt(values.activeWindowSeconds, "activeWindowSeconds"),
    sessionInactivityMinutes: clampInt(values.sessionInactivityMinutes, "sessionInactivityMinutes"),
    eventRetentionDays: clampInt(values.eventRetentionDays, "eventRetentionDays"),
    sessionRetentionDays: clampInt(values.sessionRetentionDays, "sessionRetentionDays"),
    excludeStaff: bool(values.excludeStaff, DEFAULT_CONFIG.excludeStaff),
    excludeTestAccounts: bool(values.excludeTestAccounts, DEFAULT_CONFIG.excludeTestAccounts),
    botFiltering: bool(values.botFiltering, DEFAULT_CONFIG.botFiltering),
    reportingTimezone: isValidTimezone(values.reportingTimezone)
      ? values.reportingTimezone
      : DEFAULT_CONFIG.reportingTimezone,
    expectedDailyVisitors: clampInt(values.expectedDailyVisitors, "expectedDailyVisitors"),
    minCellSize: clampInt(values.minCellSize, "minCellSize"),
    weeklySummaryRecipients: cleanRecipients(values.weeklySummaryRecipients),
    collectIpAddress: bool(values.collectIpAddress, DEFAULT_CONFIG.collectIpAddress),
    ipRetentionDays: clampInt(values.ipRetentionDays, "ipRetentionDays"),
    excludedIpAddresses: cleanIpList(values.excludedIpAddresses),
  };
  // The active window must cover at least two missed heartbeats, otherwise
  // one slow request would make a visitor flicker out of the live count.
  const minWindow = c.heartbeatSeconds * 2 + 5;
  if (c.activeWindowSeconds < minWindow) c.activeWindowSeconds = Math.min(LIMITS.activeWindowSeconds.max, minWindow);
  return c;
}

/** Turn setting rows into the flat map `parseConfig` expects. */
export function rowsToValues(rows: { key: string; value: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (r.key.startsWith(SETTING_PREFIX)) out[r.key.slice(SETTING_PREFIX.length)] = r.value;
  }
  return out;
}

/**
 * How long without a received event is still normal for this site. A site that
 * expects 30 visitors a day will often go hours without one, so a fixed
 * "no events in 15 minutes" alarm would cry wolf. Scaled to expected traffic,
 * bounded between 15 minutes and 24 hours.
 */
export function staleAfterMinutes(expectedDailyVisitors: number): number {
  const visitors = Math.max(1, expectedDailyVisitors);
  const minutesPerVisitor = (24 * 60) / visitors;
  return Math.min(24 * 60, Math.max(15, Math.ceil(minutesPerVisitor * 3)));
}

/** Settings that only a Super Admin may change. */
export const SUPER_ADMIN_ONLY_KEYS: (keyof AnalyticsConfig)[] = [
  "enabled",
  "realtimeEnabled",
  "eventRetentionDays",
  "sessionRetentionDays",
  "excludeStaff",
  "excludeTestAccounts",
  "botFiltering",
  "weeklySummaryRecipients",
  "collectIpAddress",
  "ipRetentionDays",
  "excludedIpAddresses",
];
