// Small pure helpers shared by the admin cards and insights. No database access.

export const DAY_MS = 24 * 60 * 60 * 1000;

export function daysSince(date: Date | string | null | undefined, now: number = Date.now()): number | null {
  if (!date) return null;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / DAY_MS));
}

export function daysAgoDate(days: number, now: number = Date.now()): Date {
  return new Date(now - days * DAY_MS);
}

export function startOfMonth(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

export function plural(n: number, one: string, many?: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : (many ?? `${one}s`)}`;
}

export function pctOf(part: number, whole: number): string {
  if (whole <= 0) return "—";
  return `${Math.round((part / whole) * 100)}%`;
}

export function money(amount: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
}

export function moneyCents(cents: number): string {
  return money(cents / 100);
}

export function ageLabel(days: number | null): string {
  if (days === null) return "—";
  if (days === 0) return "today";
  return days === 1 ? "1 day" : `${days} days`;
}
