// Seller scorecards (SP-M5g): the numbers, worked out from facts the caller has already read. Pure: no database,
// no clock of its own. Every edge (zero denominators, a line with both a case and a bank dispute, the period's ends,
// a seller's time zone) is decided here so it can be tested without a database.
//
// Nothing in a scorecard changes a seller's tier, reserve, listings or status. It is a read-only summary, and the
// orders, cases and disputes it counts stay the truth: a card is rebuilt from them whenever it is recomputed.
import { isFraud, stageOf } from "./chargeback-core";
import { addDays } from "./fulfilment-core";

export const METRIC_KEYS = ["DEFECT_RATE", "LATE_SHIPMENT", "RESPONSE_TIME", "CANCELLATION", "RATING"] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

export const PERIOD_DAYS = 90;
/** Records listed under one number. The rest are counted, never dropped from the count. */
export const MAX_RECORDS = 25;
/** The "check whether this applies" warning starts here, as a share of each INFORM threshold. */
export const INFORM_WARN_PERCENT = 75;
export const SELLER_CANCEL_SYSTEM = "system:market";
/** What an auto-canceled order is stamped with, so it counts as the seller not shipping. */
export const OVERDUE_CANCEL_ACTOR = "system:overdue";

// ---- Time zones and periods ----

export const DEFAULT_ZONE = "America/New_York";

export function safeZone(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_ZONE;
  }
}

/** The calendar day an instant falls on in a time zone, as YYYY-MM-DD. */
export function localDay(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: safeZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return get("year") + "-" + get("month") + "-" + get("day");
}

const parseDay = (day: string): [number, number, number] => day.split("-").map(Number) as [number, number, number];
const pad = (n: number) => String(n).padStart(2, "0");

/** A calendar day moved by whole days. Calendar arithmetic, so clock changes don't matter. */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = parseDay(day);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** A calendar day moved by whole months. A day the month doesn't have (31 March back one month) becomes its last day. */
export function shiftMonths(day: string, months: number): string {
  const [y, m, d] = parseDay(day);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return first.getUTCFullYear() + "-" + pad(first.getUTCMonth() + 1) + "-" + pad(Math.min(d, last));
}

/** How far a zone's clock is ahead of UTC at an instant, in ms. */
function offsetAt(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a calendar day starts in a time zone. Where the clocks go forward at midnight (Havana, Santiago) that day has
 * no midnight and starts at 1:00, so the first instant that belongs to it is looked for.
 */
export function dayStart(day: string, tzName: string): Date {
  const tz = safeZone(tzName);
  const [y, m, d] = parseDay(day);
  const wall = Date.UTC(y, m - 1, d);
  let guess = wall - offsetAt(wall, tz);
  guess = wall - offsetAt(guess, tz);
  if (localDay(new Date(guess), tz) >= day) return new Date(guess);
  let before = guess;
  let after = guess + 86_400_000;
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2);
    if (localDay(new Date(mid), tz) >= day) after = mid;
    else before = mid;
  }
  return new Date(after);
}

export interface Period {
  /** Included. */
  start: Date;
  /** Not included. */
  end: Date;
}

/** The last `days` whole days before today in the seller's own time zone. Today isn't in it, so a run at any hour of a day gives the same period. */
export function rollingPeriod(now: Date, tz: string, days: number = PERIOD_DAYS): Period {
  const today = localDay(now, tz);
  return { start: dayStart(shiftDay(today, -days), tz), end: dayStart(today, tz) };
}

export const inPeriod = (at: Date | null | undefined, p: Period): boolean => !!at && at.getTime() >= p.start.getTime() && at.getTime() < p.end.getTime();

/** The 12 months up to now, from the start of today's date a year ago in the seller's time zone. */
export function yearPeriod(now: Date, tz: string): Period {
  return { start: dayStart(shiftMonths(localDay(now, tz), -12), tz), end: new Date(now.getTime() + 1) };
}

// ---- What counts as a defect ----

const BUYER_OUTCOMES = ["REFUND_FULL", "REFUND_PARTIAL", "REPLACEMENT"];

/** A case that ended with the buyer getting a refund or a replacement. A withdrawn case, a refused one and one still open don't count. */
export const caseResolvedForBuyer = (c: { status: string; outcome: string | null }): boolean => c.status === "RESOLVED" && c.outcome !== null && BUYER_OUTCOMES.includes(c.outcome);

/** A bank dispute Stripe closed as lost, over something other than "I never made this payment". A late win clears it. */
export const lostNonFraudChargeback = (c: { stripeStatus: string; reason: string; lateWinAt: Date | null }): boolean =>
  stageOf(c.stripeStatus) === "lost" && c.lateWinAt === null && !isFraud(c.reason);

/**
 * Whether the seller canceled a paid part. A shipped order has a status of its own, so only an unshipped one can be here.
 * A booking says who canceled it on the booking. An order we canceled because it was never sent is the seller's too.
 */
export function sellerCanceled(s: { status: string; goods: boolean; canceledBy: string | null; bookingStatuses: string[] }): boolean {
  if (!s.goods) return s.bookingStatuses.includes("CANCELED_BY_SELLER");
  return s.status === "CANCELED" && s.canceledBy !== null && s.canceledBy !== SELLER_CANCEL_SYSTEM;
}

// ---- Facts the caller reads ----

export interface LineFact {
  id: string;
  /** Cases on this line that ended in the buyer's favour. */
  caseIds: string[];
  /** Lost bank disputes that aren't about fraud, on this line's part of the order. */
  chargebackIds: string[];
}

export interface SubFact {
  id: string;
  orderId: string;
  simulated: boolean;
  paidAt: Date;
  status: string;
  goods: boolean;
  handlingDays: number | null;
  shippedAt: Date | null;
  canceledBySeller: boolean;
  lines: LineFact[];
}

export interface CaseFact {
  id: string;
  simulated: boolean;
  openedAt: Date;
  firstSellerReplyAt: Date | null;
}

/** `averageHundredths` is the average times 100 (4.62 is 462), or null when there are no reviews. Cards saved before reviews existed say it isn't available. */
export type RatingFact = { available: false } | { available: true; averageHundredths: number | null; count: number };

export interface RecordRef {
  kind: "order" | "case" | "chargeback";
  id: string;
  /** For an order, the part of it that is this seller's. */
  orderId?: string;
}

export interface Records {
  items: RecordRef[];
  /** How many more there are than the list shows. */
  more: number;
}

export interface RateNumber {
  numerator: number;
  denominator: number;
  /** Basis points, rounded half up. Null when there is nothing to divide by. */
  bps: number | null;
  records: Records;
}

export interface MedianNumber {
  /** Whole minutes. Null while no case has had a reply. */
  medianMinutes: number | null;
  answered: number;
  opened: number;
  records: Records;
}

export interface Metrics {
  DEFECT_RATE: RateNumber;
  LATE_SHIPMENT: RateNumber;
  RESPONSE_TIME: MedianNumber;
  CANCELLATION: RateNumber;
  RATING: RatingFact;
}

export interface Scorecard {
  periodStart: string;
  periodEnd: string;
  ordersCounted: number;
  // Every paid order in the period was simulated, so those were counted and the card says so.
  simulatedOnly: boolean;
  metrics: Metrics;
}

export const bpsOf = (numerator: number, denominator: number): number | null => (denominator > 0 ? Math.floor((numerator * 20000 + denominator) / (denominator * 2)) : null);

/** The average of the reviews at each star rating, rounded half up, and how many there are. */
export function ratingFact(stars: { rating: number; count: number }[]): RatingFact {
  const count = stars.reduce((n, s) => n + s.count, 0);
  const sum = stars.reduce((n, s) => n + s.rating * s.count, 0);
  return { available: true, averageHundredths: count > 0 ? Math.floor((sum * 200 + count) / (count * 2)) : null, count };
}

/** Each record once, in the order given. */
const records = (all: RecordRef[]): Records => {
  const seen = new Set<string>();
  const items = all.filter((r) => !seen.has(r.kind + ":" + r.id) && !!seen.add(r.kind + ":" + r.id));
  return { items: items.slice(0, MAX_RECORDS), more: Math.max(0, items.length - MAX_RECORDS) };
};
const rate = (numerator: number, denominator: number, items: RecordRef[]): RateNumber => ({ numerator, denominator, bps: bpsOf(numerator, denominator), records: records(items) });

/** The part of a seller's paid orders that counts: real ones, unless every one of them was simulated. */
export function pickOrders<T extends { simulated: boolean }>(all: T[]): { picked: T[]; simulatedOnly: boolean } {
  const real = all.filter((s) => !s.simulated);
  if (real.length > 0) return { picked: real, simulatedOnly: false };
  return { picked: all, simulatedOnly: all.length > 0 };
}

export const isLate = (s: { paidAt: Date; handlingDays: number | null; shippedAt: Date | null }): boolean =>
  s.shippedAt !== null && s.handlingDays !== null && s.shippedAt.getTime() > addDays(s.paidAt, s.handlingDays).getTime();

/** The middle of the numbers, in whole minutes. With two in the middle, their average rounded down. */
export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid] : Math.floor((v[mid - 1] + v[mid]) / 2);
}

export const replyMinutes = (c: CaseFact): number | null => (c.firstSellerReplyAt ? Math.max(0, Math.floor((c.firstSellerReplyAt.getTime() - c.openedAt.getTime()) / 60_000)) : null);

/**
 * One seller's card for a period. `subs` are the paid parts of their orders (any date: the period is applied
 * here, on the day the order was paid), and `cases` their cases (applied on the day it was opened).
 *
 * Defect rate: lines that had a case end in the buyer's favour, or a lost non-fraud bank dispute, out of the lines on
 * orders that went ahead (paid and not canceled). A line counts once, however many things went wrong with it.
 * Late shipment: shipped after the day paid plus the handling days, out of everything shipped that had a promise.
 * Cancellation: canceled by the seller, out of everything paid.
 * Response time: the middle time, in minutes, from a case opening to the seller's first reply.
 */
export function buildScorecard(input: { period: Period; subs: SubFact[]; cases: CaseFact[]; rating: RatingFact }): Scorecard {
  const { period } = input;
  const { picked, simulatedOnly } = pickOrders(input.subs.filter((s) => inPeriod(s.paidAt, period)));
  const wentAhead = picked.filter((s) => s.status !== "CANCELED");
  const lines = wentAhead.flatMap((s) => s.lines.map((l) => ({ sub: s, line: l })));
  const defective = lines.filter(({ line }) => line.caseIds.length + line.chargebackIds.length > 0);
  const defectRecords: RecordRef[] = defective.flatMap(({ sub, line }) => [
    ...line.caseIds.map((id) => ({ kind: "case" as const, id })),
    ...line.chargebackIds.map((id) => ({ kind: "chargeback" as const, id })),
    { kind: "order" as const, id: sub.id, orderId: sub.orderId },
  ]);

  const shipped = picked.filter((s) => s.shippedAt !== null && s.handlingDays !== null);
  const late = shipped.filter(isLate);
  const canceled = picked.filter((s) => s.canceledBySeller);
  const asOrder = (s: SubFact): RecordRef => ({ kind: "order", id: s.id, orderId: s.orderId });

  const openedCases = input.cases.filter((c) => inPeriod(c.openedAt, period) && (simulatedOnly ? true : !c.simulated));
  const minutes = openedCases.map(replyMinutes).filter((m): m is number => m !== null);

  return {
    periodStart: period.start.toISOString(),
    periodEnd: period.end.toISOString(),
    ordersCounted: picked.length,
    simulatedOnly,
    metrics: {
      DEFECT_RATE: rate(defective.length, lines.length, defectRecords),
      LATE_SHIPMENT: rate(late.length, shipped.length, late.map(asOrder)),
      RESPONSE_TIME: { medianMinutes: median(minutes), answered: minutes.length, opened: openedCases.length, records: records(openedCases.map((c) => ({ kind: "case" as const, id: c.id }))) },
      CANCELLATION: rate(canceled.length, picked.length, canceled.map(asOrder)),
      RATING: input.rating,
    },
  };
}

// ---- What is shown ----

export type Audience = "admin" | "seller";

export interface ShownCard {
  periodStart: string;
  periodEnd: string;
  ordersCounted: number;
  simulatedOnly: boolean;
  minOrders: number;
  /** Fewer orders than the minimum. No number is sent to the page at all, so there is nothing to show by accident. */
  enough: boolean;
  metrics: Partial<Metrics>;
  /** The share of lines with a problem a seller should stay under, in basis points. */
  defectTargetBps: number;
}

/**
 * The card as a page may see it. Under the minimum number of orders there is no number to see: not even a count of
 * cases or a median, because with so few orders one of them would point at one buyer.
 */
export function showCard(card: Scorecard, policy: { metrics: readonly MetricKey[]; minOrders: number; defectTargetBps: number }): ShownCard {
  const enough = card.ordersCounted >= policy.minOrders;
  const metrics: Partial<Metrics> = {};
  if (enough) for (const key of policy.metrics) (metrics as Record<MetricKey, unknown>)[key] = card.metrics[key];
  return { periodStart: card.periodStart, periodEnd: card.periodEnd, ordersCounted: card.ordersCounted, simulatedOnly: card.simulatedOnly, minOrders: policy.minOrders, enough, metrics, defectTargetBps: policy.defectTargetBps };
}

// ---- The 12-month counter (INFORM Consumers Act) ----

export interface InformFact {
  paidAt: Date;
  simulated: boolean;
  status: string;
  /** Gross of the physical-goods lines on this part of the order, in cents. Zero when it has none. */
  physicalGrossCents: number;
  physicalLines: number;
}

export interface InformCount {
  sales: number;
  grossCents: number;
}

/** Sales of physical goods in the period: each paid part with at least one physical line is one sale. Simulated, canceled and refunded orders are left out. */
export function informCount(parts: InformFact[], period: Period): InformCount {
  const counted = parts.filter((p) => !p.simulated && p.physicalLines > 0 && p.status !== "CANCELED" && p.status !== "REFUNDED" && inPeriod(p.paidAt, period));
  return { sales: counted.length, grossCents: counted.reduce((n, p) => n + p.physicalGrossCents, 0) };
}

export type InformLevel = "off" | "below" | "near" | "reached";

/** Near means at least 75% of both numbers, the way the law needs both. With either threshold unset the warning is off. */
export function informLevel(count: InformCount, thresholds: { salesCount: number | null; grossCents: number | null }): InformLevel {
  const { salesCount, grossCents } = thresholds;
  if (salesCount === null || grossCents === null || salesCount <= 0 || grossCents <= 0) return "off";
  if (count.sales >= salesCount && count.grossCents >= grossCents) return "reached";
  if (count.sales * 100 >= salesCount * INFORM_WARN_PERCENT && count.grossCents * 100 >= grossCents * INFORM_WARN_PERCENT) return "near";
  return "below";
}

// ---- Overdue orders ----

export interface PartFact {
  status: string;
  goods: boolean;
  paidAt: Date | null;
  handlingDays: number | null;
  shippedAt: Date | null;
  trackingNumber: string | null;
}

/** Paid, still to ship, past its handling time and with no tracking number. One with a tracking number is never overdue. */
export function isOverdue(p: PartFact, now: Date): boolean {
  if (!p.goods || (p.status !== "PAID" && p.status !== "ACCEPTED")) return false;
  if (p.trackingNumber !== null || p.shippedAt !== null) return false;
  if (p.paidAt === null || p.handlingDays === null) return false;
  return now.getTime() > addDays(p.paidAt, p.handlingDays).getTime();
}

export const overdueSince = (p: { paidAt: Date; handlingDays: number }): Date => addDays(p.paidAt, p.handlingDays);

/** Why an overdue order is left for an admin to look at instead of being canceled by the sweep. Null when the sweep may deal with it. */
export function cancelBlock(p: { openHold: boolean; openCase: boolean; refundedCents: number; refundInFlight: boolean; underReview: boolean }): string | null {
  if (p.underReview) return "It is under review.";
  if (p.openHold) return "Its payout is on hold.";
  if (p.openCase) return "A buyer case is open on it.";
  if (p.refundInFlight) return "A refund on it hasn't finished.";
  if (p.refundedCents > 0) return "Part of it was already refunded.";
  return null;
}

export type SweepStep = "none" | "skip" | "warn" | "wait" | "cancel";

/**
 * What the sweep does with one order. It warns first, waits until the warning is old enough, and cancels only an
 * order that is still overdue and still has no tracking number when that time comes.
 */
export function sweepStep(a: { overdue: boolean; blocked: string | null; warnedAt: Date | null; cancelAfter: Date | null; now: Date }): SweepStep {
  if (!a.overdue) return "none";
  if (a.blocked !== null) return "skip";
  if (a.warnedAt === null || a.cancelAfter === null) return "warn";
  return a.now.getTime() >= a.cancelAfter.getTime() ? "cancel" : "wait";
}

export const cancelAfterOf = (warnedAt: Date, graceHours: number): Date => new Date(warnedAt.getTime() + graceHours * 3_600_000);
