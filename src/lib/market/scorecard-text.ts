// The words and links for scorecards. Pure. Plain wording: a scorecard describes orders, it doesn't judge a person,
// and nothing here says a seller is penalized or that a law applies to them.
import { localDay, safeZone, type Audience, type InformCount, type InformLevel, type MetricKey, type RecordRef } from "./scorecard-core";

export const NOT_ENOUGH = "Not enough orders yet";

export const METRIC_TEXT: Record<MetricKey, { label: string; unit: string; help: string }> = {
  DEFECT_RATE: {
    label: "Order problems",
    unit: "order lines",
    help: "Order lines where a buyer's case ended in their favour, or a bank dispute was lost, out of the lines on orders that went ahead. A line counts once, even if both happened. Disputes the bank marks as fraud are left out.",
  },
  LATE_SHIPMENT: {
    label: "Late shipments",
    unit: "shipped orders",
    help: "Orders that shipped after the handling time the seller promised, out of the orders that shipped.",
  },
  RESPONSE_TIME: {
    label: "Time to first reply on a case",
    unit: "cases",
    help: "The middle time between a buyer opening a case and the seller's first reply. Cases that haven't had a reply yet aren't in the middle.",
  },
  CANCELLATION: {
    label: "Canceled by the seller",
    unit: "paid orders",
    help: "Paid orders the seller canceled, including orders we canceled because nothing shipped, out of all paid orders.",
  },
  RATING: {
    label: "Rating",
    unit: "reviews",
    help: "The average star rating of the reviews published in this period.",
  },
};

export const RATING_NOT_AVAILABLE = "Ratings aren't available yet.";

/** 462 becomes "4.62 out of 5". */
export const ratingText = (hundredths: number): string => (hundredths / 100).toFixed(2) + " out of 5";
export const ratingCountText = (count: number): string => (count === 0 ? "No reviews published" : "From " + count + (count === 1 ? " review" : " reviews"));

/** 130 becomes "1.3%". For display only. */
export const percentText = (bps: number): string => {
  const tenths = Math.round(bps / 10);
  return (tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1)) + "%";
};

export function rateText(r: { numerator: number; denominator: number; bps: number | null }, unit: string): string {
  if (r.bps === null || r.denominator === 0) return "No " + unit + " in this period";
  return r.numerator + " of " + r.denominator + " " + unit + " (" + percentText(r.bps) + ")";
}

export function durationText(minutes: number): string {
  if (minutes < 60) return minutes === 1 ? "1 minute" : minutes + " minutes";
  const hours = Math.round(minutes / 6) / 10;
  if (hours < 48) return (Number.isInteger(hours) ? String(hours) : hours.toFixed(1)) + (hours === 1 ? " hour" : " hours");
  const days = Math.round(minutes / 144) / 10;
  return (Number.isInteger(days) ? String(days) : days.toFixed(1)) + " days";
}

export function medianText(m: { medianMinutes: number | null; answered: number; opened: number }): string {
  if (m.opened === 0) return "No cases in this period";
  if (m.medianMinutes === null) return "No replies yet on " + m.opened + (m.opened === 1 ? " case" : " cases");
  return durationText(m.medianMinutes) + " (middle of " + m.answered + " replied of " + m.opened + (m.opened === 1 ? " case)" : " cases)");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayText(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return d + " " + MONTHS[m - 1] + " " + y;
}

/** "3 Jan 2027 to 2 Apr 2027", on the seller's own calendar. The end of a period isn't in it, so the last day shown is the day before. */
export function periodText(startIso: string, endIso: string, timezone: string): string {
  const tz = safeZone(timezone);
  return dayText(localDay(new Date(startIso), tz)) + " to " + dayText(localDay(new Date(new Date(endIso).getTime() - 1), tz));
}

export const notEnoughDetail = (counted: number, min: number): string => counted + " of " + min + " orders so far. A score shows once there are " + min + ".";

export function targetText(bps: number | null, target: number): string | null {
  if (bps === null) return null;
  return bps < target ? "Under the " + percentText(target) + " target." : "At or over the " + percentText(target) + " target.";
}

export const SIMULATED_ONLY = "Every order in this period was a test order, so those are what is counted here.";
export const NO_AUTO_CHANGE = "A scorecard never changes a seller's tier, payout reserve, listings or status. An admin does that from the links below.";
export const SCORECARDS_OFF = "Scorecards are off until a Super Admin sets the scorecard values on the Policy page.";
export const SELLER_SCORECARD_OFF = "Your scorecard isn't switched on yet.";

/** Where a record lives. A seller only ever gets links to their own pages. */
export function recordHref(r: RecordRef, audience: Audience, sellerId: string): string {
  const id = encodeURIComponent(r.id);
  if (audience === "admin") {
    if (r.kind === "order") return "/admin/market/orders/" + encodeURIComponent(r.orderId ?? r.id);
    return "/admin/market/" + (r.kind === "case" ? "cases/" : "chargebacks/") + id;
  }
  const base = r.kind === "order" ? "/account/seller/orders/" : r.kind === "case" ? "/account/seller/cases/" : "/account/seller/chargebacks/";
  return base + id + "?sellerId=" + encodeURIComponent(sellerId);
}

export const recordLabel = (r: RecordRef): string => (r.kind === "order" ? "Order " : r.kind === "case" ? "Case " : "Bank dispute ") + r.id.slice(-6);

// ---- The 12-month counter ----

const dollars = (cents: number): string => "$" + Math.floor(cents / 100).toLocaleString("en-US");

export function informLine(count: InformCount): string {
  return count.sales + (count.sales === 1 ? " sale" : " sales") + " of physical goods, " + dollars(count.grossCents) + " gross, in the last 12 months.";
}

export function informWarning(level: InformLevel): string | null {
  if (level === "near") return "This seller is close to the sales numbers where the INFORM Consumers Act may matter. Check whether this applies.";
  if (level === "reached") return "This seller is at or over the sales numbers where the INFORM Consumers Act may matter. Check whether this applies.";
  return null;
}

// ---- Overdue orders ----

export const OVERDUE_INTRO = "Paid orders where the seller's handling time has passed and no tracking number has been added. Nothing is canceled from here.";
export const OVERDUE_EMPTY = "No overdue orders right now.";

export const AUTO_CANCEL_REASON = "Canceled because it wasn't shipped within the handling time and the seller was warned first.";

export const warningSubject = "An order is past its handling time";
export const warningBody = (hoursLeft: number): string =>
  "An order you haven't shipped is past the handling time on its listing. Add a tracking number soon. If it still has no tracking number in about " + hoursLeft + (hoursLeft === 1 ? " hour" : " hours") + ", we'll cancel it and refund the buyer.";
