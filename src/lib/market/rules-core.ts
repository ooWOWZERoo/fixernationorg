// The approved marketplace rules, stored as Settings (docs/market/APPROVED_RULES.md).
// Pure: imports only the typed errors. A missing or broken rule stops the job that
// needs it, so none that touches money has a fallback value here (see RULE_DEFAULTS).
import { MarketRuleError } from "./errors";

export const RULE_NAMES = [
  "autoDeliveryDays",
  "payoutDelayDays",
  "payoutCadence",
  "newSellerDelayDays",
  "newSellerPeriodDays",
  "reservationMinutes",
  "balanceDueDays",
  "serviceReleaseDays",
  "cancelFreeHours",
  "bookingOverdueDays",
  "bookingReminderHours",
  "holdReviewDays",
] as const;
export type RuleName = (typeof RULE_NAMES)[number];

export const WEEKDAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export type RuleValue<K extends RuleName> = K extends "payoutCadence" ? { every: "week"; day: Weekday } : number;
export type RuleValues<K extends RuleName = RuleName> = { [P in K]: RuleValue<P> };

/**
 * What counts until a Super Admin saves another value. Only for a rule that moves no money and changes no booking.
 * The owner still has to confirm these numbers (B16 and B17 in APPROVED_RULES.md).
 */
export const RULE_DEFAULTS: Partial<Record<RuleName, string>> = { bookingOverdueDays: "3", bookingReminderHours: "24" };

/** Rules that only add a list for admins. Not being set is fine: the list just isn't there. The owner picks the number (APPROVED_RULES.md). */
export const OPTIONAL_RULES: readonly RuleName[] = ["holdReviewDays"];

export const ruleKey = (name: RuleName): string => "market.rules." + name;

/** Shown to admins, so they match the labels on the Marketplace page. */
export const RULE_LABELS: Record<RuleName, string> = {
  autoDeliveryDays: "Automatic delivery",
  payoutDelayDays: "Payout wait",
  payoutCadence: "Payout day",
  newSellerDelayDays: "Payout wait for new sellers",
  newSellerPeriodDays: "New seller period",
  reservationMinutes: "Checkout hold",
  balanceDueDays: "Time to pay a service balance",
  serviceReleaseDays: "Service payout wait",
  cancelFreeHours: "Free cancellation cutoff",
  bookingOverdueDays: "Booking with no outcome",
  bookingReminderHours: "Booking reminder",
  holdReviewDays: "Old payout holds",
};

/**
 * Input limits, not business rules. Stripe sets the two that matter: a checkout
 * lasts 30 minutes at least and 24 hours at most, and we add a minute to ours.
 */
export const RULE_LIMITS: Record<Exclude<RuleName, "payoutCadence">, { min: number; max: number }> = {
  autoDeliveryDays: { min: 1, max: 365 },
  payoutDelayDays: { min: 0, max: 365 },
  newSellerDelayDays: { min: 0, max: 365 },
  newSellerPeriodDays: { min: 0, max: 3650 },
  reservationMinutes: { min: 30, max: 1439 },
  balanceDueDays: { min: 1, max: 365 },
  serviceReleaseDays: { min: 0, max: 365 },
  cancelFreeHours: { min: 0, max: 8760 },
  bookingOverdueDays: { min: 1, max: 365 },
  bookingReminderHours: { min: 1, max: 168 },
  holdReviewDays: { min: 1, max: 365 },
};

export type ParsedRule<K extends RuleName = RuleName> = { ok: true; value: RuleValue<K> } | { ok: false; problem: string };

/** Reads one stored value. Used for both saving and loading, so nothing can be saved that can't be read back. */
export function parseRule<K extends RuleName>(name: K, raw: string | null | undefined): ParsedRule<K> {
  if (raw === null || raw === undefined || raw === "") return { ok: false, problem: "This rule isn't set." };
  if (name === "payoutCadence") {
    const day = WEEKDAYS.find((d) => raw === "weekly:" + d);
    return day ? { ok: true, value: { every: "week", day } as RuleValue<K> } : { ok: false, problem: "Choose a day of the week." };
  }
  const { min, max } = RULE_LIMITS[name as Exclude<RuleName, "payoutCadence">];
  const n = /^(0|[1-9]\d{0,5})$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= min && n <= max)) return { ok: false, problem: "Enter a whole number from " + min + " to " + max + "." };
  return { ok: true, value: n as RuleValue<K> };
}

export interface RuleState {
  name: RuleName;
  /** As stored, even when it can't be used. Null when the row is missing. */
  value: string | null;
  problem: string | null;
}

export function ruleStates(rows: { key: string; value: string }[]): RuleState[] {
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  return RULE_NAMES.map((name) => {
    const value = stored.get(ruleKey(name)) ?? RULE_DEFAULTS[name] ?? null;
    const parsed = parseRule(name, value);
    return { name, value, problem: parsed.ok || (value === null && OPTIONAL_RULES.includes(name)) ? null : parsed.problem };
  });
}

/** The rules a job needs, or an error that names every one to fix. */
export function requireRules<K extends RuleName>(rows: { key: string; value: string }[], names: readonly K[]): RuleValues<K> {
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const values: Partial<Record<RuleName, unknown>> = {};
  const broken: string[] = [];
  for (const name of names) {
    const parsed = parseRule(name, stored.get(ruleKey(name)) ?? RULE_DEFAULTS[name]);
    if (parsed.ok) values[name] = parsed.value;
    else broken.push(RULE_LABELS[name]);
  }
  if (broken.length > 0) {
    throw new MarketRuleError("rules_not_configured", "This can't run until a Super Admin sets these rules on the Marketplace page: " + broken.join(", ") + ".", 503);
  }
  return values as RuleValues<K>;
}
