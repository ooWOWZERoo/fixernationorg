// Reporting date ranges. Reports use calendar days in the reporting timezone
// (Eastern unless changed), so "yesterday" means the same thing to an admin in
// Florida as to the server. Dates travel as "YYYY-MM-DD" strings. Pure.

export type Preset = "today" | "yesterday" | "last7" | "last30" | "last90" | "thisMonth" | "lastMonth" | "ytd" | "custom";
export type Compare = "none" | "previous" | "year";

export const PRESETS: { value: Preset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "last90", label: "Last 90 days" },
  { value: "thisMonth", label: "This month" },
  { value: "lastMonth", label: "Last month" },
  { value: "ytd", label: "Year to date" },
  { value: "custom", label: "Custom" },
];

export interface LocalRange {
  /** First day, inclusive. */
  from: string;
  /** Last day, inclusive. */
  to: string;
}

export const MAX_CUSTOM_DAYS = 800;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isYmd(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const m = YMD.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function toUtcMs(ymd: string): number {
  const m = YMD.exec(ymd)!;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

function fromUtcMs(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function addDays(ymd: string, n: number): string {
  return fromUtcMs(toUtcMs(ymd) + n * 86_400_000);
}

/** Days from a to b, counting both ends. Same day is 1. */
export function dayCount(r: LocalRange): number {
  return Math.round((toUtcMs(r.to) - toUtcMs(r.from)) / 86_400_000) + 1;
}

/** The calendar date it currently is in the given timezone. */
export function localDate(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function resolveRange(preset: Preset, tz: string, now: Date, custom?: { from?: unknown; to?: unknown }): LocalRange {
  const today = localDate(now, tz);
  const [y, m] = [today.slice(0, 4), today.slice(5, 7)];
  switch (preset) {
    case "today": return { from: today, to: today };
    case "yesterday": { const d = addDays(today, -1); return { from: d, to: d }; }
    case "last7": return { from: addDays(today, -6), to: today };
    case "last30": return { from: addDays(today, -29), to: today };
    case "last90": return { from: addDays(today, -89), to: today };
    case "thisMonth": return { from: `${y}-${m}-01`, to: today };
    case "lastMonth": {
      const firstThis = `${y}-${m}-01`;
      const lastPrev = addDays(firstThis, -1);
      return { from: `${lastPrev.slice(0, 7)}-01`, to: lastPrev };
    }
    case "ytd": return { from: `${y}-01-01`, to: today };
    case "custom": {
      if (isYmd(custom?.from) && isYmd(custom?.to)) {
        const a = custom!.from as string;
        const b = custom!.to as string;
        const r = a <= b ? { from: a, to: b } : { from: b, to: a };
        if (dayCount(r) <= MAX_CUSTOM_DAYS) return r;
      }
      return { from: addDays(today, -29), to: today };
    }
  }
}

/** The stretch of equal length that ends the day before this one starts. */
export function previousPeriod(r: LocalRange): LocalRange {
  const n = dayCount(r);
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}

function shiftYear(ymd: string, years: number): string {
  const y = +ymd.slice(0, 4) + years;
  const m = ymd.slice(5, 7);
  let d = +ymd.slice(8, 10);
  if (m === "02" && d === 29) {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    if (!leap) d = 28;
  }
  return `${String(y).padStart(4, "0")}-${m}-${String(d).padStart(2, "0")}`;
}

/** The same calendar dates one year earlier. */
export function previousYear(r: LocalRange): LocalRange {
  return { from: shiftYear(r.from, -1), to: shiftYear(r.to, -1) };
}

function offsetMs(utcMs: number, tz: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = dtf.formatToParts(new Date(utcMs));
  const g = (t: string) => +p.find((x) => x.type === t)!.value;
  const asUtc = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second"));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The exact moment a calendar day begins in the timezone. */
export function dayStartUtc(ymd: string, tz: string): Date {
  const guess = toUtcMs(ymd);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return new Date(t);
}

/** Half-open [start, end) instants covering every day in the range. */
export function rangeBounds(r: LocalRange, tz: string): { start: Date; end: Date } {
  return { start: dayStartUtc(r.from, tz), end: dayStartUtc(addDays(r.to, 1), tz) };
}

export function eachDay(r: LocalRange): string[] {
  const out: string[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function formatRange(r: LocalRange): string {
  const f = (s: string) => new Date(toUtcMs(s)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return r.from === r.to ? f(r.from) : `${f(r.from)} to ${f(r.to)}`;
}
