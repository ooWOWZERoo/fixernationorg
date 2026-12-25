// Works out when a seller can be booked. Pure: no imports and no database, so clock changes can be tested.
// Hours are clock times on the seller's calendar. They become instants here, through the seller's time zone and nowhere else.

export const MAX_SLOT_DAYS = 60;
/** How far ahead anyone can look for a time. A technical limit, not a seller setting. */
export const MAX_DAYS_AHEAD = 365;
export const MAX_SLOTS = 2000;
export const DAY_MINUTES = 1440;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Bookings that take up the seller's time. The exclusion constraint in the M4a migration lists the same ones. */
export const BLOCKING_STATUSES = ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE"] as const;

export interface HoursRule {
  /** 0 is Sunday. */
  weekday: number;
  startMinute: number;
  /** 1440 is midnight at the end of the day. */
  endMinute: number;
  active: boolean;
}

/** A day that doesn't follow the weekly hours. It replaces them. */
export interface HoursException {
  /** YYYY-MM-DD on the seller's calendar. */
  date: string;
  closed: boolean;
  startMinute: number | null;
  endMinute: number | null;
}

export interface Span {
  startAt: Date;
  endAt: Date;
}

export interface SlotInput {
  rules: HoursRule[];
  exceptions: HoursException[];
  existingBookings: (Span & { status: string })[];
  durationMinutes: number;
  leadTimeHours: number;
  tz: string;
  /** First and last day to look at, YYYY-MM-DD on the seller's calendar. Both are included. */
  from: string;
  to: string;
  now?: Date;
}

export interface SlotList {
  /** The IANA name the times belong to. */
  timezone: string;
  slots: Span[];
  /** True when the list was cut short at MAX_SLOTS. */
  more: boolean;
}

// ---- dates and time zones ---------------------------------------------------

/** The day as UTC midnight, or null when it isn't a real date. Used for counting days only, never as an instant. */
export function parseDay(day: string): number | null {
  const m = /^(2\d{3})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dayText(ms) === day ? ms : null;
}
const dayText = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const ms = parseDay(day);
  if (ms === null) throw new RangeError("Not a date: " + day);
  return dayText(ms + n * DAY);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(tz, f);
  }
  return f;
}

/** What the clock on the wall reads at an instant, written as if it were UTC. */
function wallClock(tz: string, ms: number): number {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(tz).formatToParts(ms)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
const offsetAt = (tz: string, ms: number): number => wallClock(tz, ms) - Math.floor(ms / 1000) * 1000;

/** The date on the seller's calendar at an instant. */
export const localDay = (tz: string, at: Date): string => dayText(wallClock(tz, at.getTime()));

interface WallTime {
  at: number;
  /** False when the clock jumped over this time. `at` is then the moment it jumped. */
  exists: boolean;
}

/** Turns clock times on one day into instants. A time the clock shows twice means the first of the two. */
function dayClock(tz: string, dayMs: number): (minute: number) => WallTime {
  const before = offsetAt(tz, dayMs - DAY);
  const after = offsetAt(tz, dayMs + 2 * DAY);
  return (minute) => {
    const wall = dayMs + minute * MINUTE;
    if (before === after) return { at: wall - before, exists: true };
    const matches = [wall - before, wall - after].filter((t) => wallClock(tz, t) === wall);
    if (matches.length > 0) return { at: Math.min(...matches), exists: true };
    // Skipped. Find the jump, to the second.
    let lo = wall - Math.max(before, after) - DAY;
    let hi = wall - Math.min(before, after) + DAY;
    while (hi - lo > 1000) {
      const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
      if (offsetAt(tz, mid) === before) lo = mid;
      else hi = mid;
    }
    return { at: hi, exists: false };
  };
}

/** The instant a clock on this calendar day shows this many minutes past midnight. A time the clock skips means the moment it jumped. */
export function clockTime(tz: string, day: string, minute: number): Date {
  const ms = parseDay(day);
  if (ms === null) throw new RangeError("Not a date: " + day);
  return new Date(dayClock(tz, ms)(minute).at);
}

/** "Pacific Time" for America/Los_Angeles. Falls back to the IANA name. */
export function zoneLabel(tz: string): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName");
  return part?.value ?? tz;
}

// ---- bookings ----------------------------------------------------------------

/** Rule R14, one booking at a time. The end isn't part of a booking, so the next can start right then. */
export function bookingOverlaps(slot: Span, bookings: (Span & { status: string })[]): boolean {
  return bookings.some((b) => (BLOCKING_STATUSES as readonly string[]).includes(b.status) && b.startAt < slot.endAt && slot.startAt < b.endAt);
}

/** The listing's own free cancellation cutoff, or market.rules.cancelFreeHours when it has none. Zero hours on a listing counts. */
export function effectiveCancelFreeHours(listingHours: number | null, ruleHours: number): number {
  return listingHours ?? ruleHours;
}

// ---- slots -------------------------------------------------------------------

/** The hours a seller is open on one day. An exception for that date is used instead of the weekly rules. */
export function hoursOn(day: string, rules: HoursRule[], exceptions: HoursException[]): { startMinute: number; endMinute: number }[] {
  const special = exceptions.filter((e) => e.date === day);
  if (special.length > 0) {
    if (special.some((e) => e.closed)) return [];
    return special.flatMap((e) => (e.startMinute !== null && e.endMinute !== null ? [{ startMinute: e.startMinute, endMinute: e.endMinute }] : []));
  }
  const weekday = new Date(parseDay(day) ?? NaN).getUTCDay();
  return rules.filter((r) => r.active && r.weekday === weekday).sort((a, b) => a.startMinute - b.startMinute);
}

/**
 * Every time a visit could start. Starts run back to back from opening time by the length of the
 * service, on the clock, so a 9:00 opening gives 9:00, 10:00, 11:00 all year. On the two days a year
 * the clocks change, a start the clock skips isn't offered, and one it shows twice is offered once, the
 * first time. A visit always gets its full length in real time and never runs past closing.
 */
export function generateSlots(input: SlotInput): SlotList {
  const { rules, exceptions, durationMinutes, leadTimeHours, tz } = input;
  const first = parseDay(input.from);
  const wanted = parseDay(input.to);
  if (first === null || wanted === null) throw new RangeError("from and to must be dates like 2027-03-14");
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1) throw new RangeError("durationMinutes must be a whole number above zero");
  const last = Math.min(wanted, first + (MAX_SLOT_DAYS - 1) * DAY);
  const now = (input.now ?? new Date()).getTime();
  const earliest = now + Math.max(0, leadTimeHours) * HOUR;
  const out: SlotList = { timezone: tz, slots: [], more: false };

  for (let dayMs = first; dayMs <= last; dayMs += DAY) {
    const hours = hoursOn(dayText(dayMs), rules, exceptions);
    if (hours.length === 0) continue;
    const clock = dayClock(tz, dayMs);
    for (const { startMinute, endMinute } of hours) {
      const closes = clock(endMinute).at;
      for (let m = startMinute; m < endMinute; m += durationMinutes) {
        const start = clock(m);
        const slot = { startAt: new Date(start.at), endAt: new Date(start.at + durationMinutes * MINUTE) };
        if (slot.endAt.getTime() > closes) break;
        if (!start.exists || start.at <= now || start.at < earliest || bookingOverlaps(slot, input.existingBookings)) continue;
        if (out.slots.length === MAX_SLOTS) return { ...out, more: true };
        out.slots.push(slot);
      }
    }
  }
  return out;
}
