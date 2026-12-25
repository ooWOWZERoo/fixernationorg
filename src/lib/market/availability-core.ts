// Wording and checks for a seller's hours, shared by the form and the server. Pure: no imports outside this folder.
import { z } from "zod";
import { DAY_MINUTES, parseDay, type HoursRule } from "./slots-core";

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** Limits on how much one seller can store. Not business rules. */
export const MAX_RULES = 70;
export const MAX_EXCEPTIONS = 200;

const minute = (min: number) => z.number().int("Pick a time.").min(min, "Pick a time.").max(DAY_MINUTES, "Pick a time.");
const ORDER = "The end has to be later than the start.";

export const ruleSchema = z
  .object({ weekday: z.number().int().min(0, "Pick a day.").max(6, "Pick a day."), startMinute: minute(0), endMinute: minute(1), active: z.boolean().default(true) })
  .strict()
  .refine((v) => v.startMinute < v.endMinute, ORDER);
export type RuleInput = z.infer<typeof ruleSchema>;

export const exceptionSchema = z
  .object({
    date: z.string().refine((v) => parseDay(v) !== null, "Pick a date."),
    closed: z.boolean(),
    startMinute: minute(0).nullable().default(null),
    endMinute: minute(1).nullable().default(null),
  })
  .strict()
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (v.closed) {
      if (v.startMinute !== null || v.endMinute !== null) fail("A closed day can't have hours.");
    } else if (v.startMinute === null || v.endMinute === null) fail("Enter the hours for that day.");
    else if (v.startMinute >= v.endMinute) fail(ORDER);
  });
export type ExceptionInput = z.infer<typeof exceptionSchema>;

/** The active hours these would run into on the same weekday. Back to back is fine, and hours that are turned off never clash. */
export function clashingRule<R extends HoursRule>(rule: HoursRule, others: R[]): R | null {
  if (!rule.active) return null;
  return others.find((o) => o.active && o.weekday === rule.weekday && o.startMinute < rule.endMinute && rule.startMinute < o.endMinute) ?? null;
}

/** 540 is "9:00 AM". The end of the day is "midnight". */
export function minuteText(m: number): string {
  if (m === DAY_MINUTES) return "midnight";
  const h = Math.floor(m / 60);
  return (h % 12 || 12) + ":" + String(m % 60).padStart(2, "0") + (h < 12 ? " AM" : " PM");
}
export const hoursText = (startMinute: number, endMinute: number): string => minuteText(startMinute) + " to " + minuteText(endMinute);

/** Reads a time field ("09:30"). Midnight as an end time means the end of the day. Null when it's blank or not a time. */
export function parseTime(value: string, end = false): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return end && minutes === 0 ? DAY_MINUTES : minutes;
}
export const timeInput = (m: number): string => String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

/** "Saturday, January 9, 2027". The date is already the seller's own, so no time zone is applied. */
export function dateText(day: string): string {
  const ms = parseDay(day);
  return ms === null ? day : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(ms);
}

/** Days open and time open in a normal week, for the top of the page. */
export function weekSummary(rules: HoursRule[]): { days: number; minutes: number } {
  const on = rules.filter((r) => r.active);
  return { days: new Set(on.map((r) => r.weekday)).size, minutes: on.reduce((n, r) => n + r.endMinute - r.startMinute, 0) };
}

/** Services longer than every set of weekly hours. Nobody could book them on a normal week. Empty until there are some hours. */
export function servicesTooLong<S extends { durationMinutes: number }>(rules: HoursRule[], services: S[]): S[] {
  const longest = Math.max(0, ...rules.filter((r) => r.active).map((r) => r.endMinute - r.startMinute));
  return longest === 0 ? [] : services.filter((s) => s.durationMinutes > longest);
}
