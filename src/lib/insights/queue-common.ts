// Small wording and date helpers shared by the admin queue-page insights.
// Pure functions, no database access.

import { DAY_MS, daysSince } from "@/lib/admin-stats";

/** "today", "1 day ago", "5 days ago". */
export function agoLabel(days: number | null): string {
  if (days === null) return "—";
  if (days === 0) return "today";
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** Whole days since the earliest of the given dates, or null when there are none. */
export function oldestDays(dates: Array<Date | string | null | undefined>, now: number): number | null {
  let earliest: number | null = null;
  for (const d of dates) {
    if (!d) continue;
    const t = new Date(d).getTime();
    if (Number.isNaN(t)) continue;
    if (earliest === null || t < earliest) earliest = t;
  }
  return earliest === null ? null : daysSince(new Date(earliest), now);
}

/** True when the date falls inside the last `days` days. */
export function withinDays(date: Date | string | null | undefined, days: number, now: number): boolean {
  if (!date) return false;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return false;
  return now - t <= days * DAY_MS && t <= now;
}

/** "under an hour", "5 hours", "3 days". Used for average response times. */
export function durationLabel(ms: number): string {
  const hours = ms / (60 * 60 * 1000);
  if (hours < 1) return "under an hour";
  if (hours < 48) {
    const h = Math.round(hours);
    return h === 1 ? "1 hour" : `${h} hours`;
  }
  const d = Math.round(ms / DAY_MS);
  return `${d} days`;
}

/** "just now", "12 min ago", "5 h ago", "3 days ago". */
export function sinceLabel(date: Date | string | null | undefined, now: number): string {
  if (!date) return "none recorded";
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return "none recorded";
  const mins = Math.floor(Math.max(0, now - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.floor(hrs / 24)} days ago`;
}

/** Dollars with cents, for commission amounts that are not whole numbers. */
export function usd2(amount: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}
