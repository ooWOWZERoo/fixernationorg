// Seller scorecards (SP-M5g), the parts that need no database: the numbers, the edges, the words, and the admin routes' guards.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/scorecard-core.ts");
const text = await loadTs("src/lib/market/scorecard-text.ts");
const policy = await loadTs("src/lib/market/policy-core.ts");
const {
  buildScorecard, showCard, rollingPeriod, yearPeriod, dayStart, shiftDay, shiftMonths, localDay, inPeriod, bpsOf, ratingFact, median, isLate, pickOrders,
  caseResolvedForBuyer, lostNonFraudChargeback, sellerCanceled, informCount, informLevel, isOverdue, cancelBlock, sweepStep, cancelAfterOf, MAX_RECORDS, OVERDUE_CANCEL_ACTOR,
} = core;

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NO_RATING = { available: false };
const PERIOD = { start: new Date("2027-01-01T00:00:00Z"), end: new Date("2027-04-01T00:00:00Z") };
let n = 0;
const line = (over = {}) => ({ id: "l" + ++n, caseIds: [], chargebackIds: [], ...over });
const sub = (over = {}) => ({
  id: "s" + ++n, orderId: "o" + n, simulated: false, paidAt: new Date("2027-02-01T12:00:00Z"), status: "DELIVERED", goods: true, handlingDays: 2,
  shippedAt: new Date("2027-02-02T12:00:00Z"), canceledBySeller: false, lines: [line()], ...over,
});
const card = (subs, cases = [], period = PERIOD) => buildScorecard({ period, subs, cases, rating: NO_RATING });

test("a seller with nothing to count gets zero denominators and no rates, never a divide by zero", () => {
  const c = card([]);
  assert.equal(c.ordersCounted, 0);
  for (const k of ["DEFECT_RATE", "LATE_SHIPMENT", "CANCELLATION"]) assert.deepEqual([c.metrics[k].numerator, c.metrics[k].denominator, c.metrics[k].bps], [0, 0, null], k);
  assert.deepEqual([c.metrics.RESPONSE_TIME.medianMinutes, c.metrics.RESPONSE_TIME.answered, c.metrics.RESPONSE_TIME.opened], [null, 0, 0]);
  assert.equal(c.simulatedOnly, false);
  assert.equal(bpsOf(0, 0), null);
  assert.equal(bpsOf(0, 5), 0);
  assert.equal(text.rateText(c.metrics.DEFECT_RATE, "order lines"), "No order lines in this period");
  assert.equal(text.medianText(c.metrics.RESPONSE_TIME), "No cases in this period");
});

test("rates are whole basis points, rounded half up", () => {
  assert.equal(bpsOf(1, 3), 3333);
  assert.equal(bpsOf(2, 3), 6667);
  assert.equal(bpsOf(1, 8), 1250);
  assert.equal(bpsOf(1, 16), 625);
  assert.equal(bpsOf(1, 32), 313);
  assert.equal(bpsOf(3, 3), 10000);
});

test("a line with both a case and a lost bank dispute counts once, and so does a line with two cases", () => {
  const both = sub({ lines: [line({ caseIds: ["c1"], chargebackIds: ["d1"] })] });
  const twoCases = sub({ lines: [line({ caseIds: ["c2", "c3"] })] });
  const clean = sub();
  const m = card([both, twoCases, clean]).metrics.DEFECT_RATE;
  assert.deepEqual([m.numerator, m.denominator, m.bps], [2, 3, 6667]);
  const only = card([both]).metrics.DEFECT_RATE;
  assert.deepEqual([only.numerator, only.denominator, only.bps], [1, 1, 10000]);
  // The records behind it name every case and dispute once, and the order.
  assert.deepEqual(only.records.items.map((r) => r.kind + ":" + r.id), ["case:c1", "chargeback:d1", "order:" + both.id]);
  assert.equal(only.records.items[2].orderId, both.orderId);
});

test("a dispute is about a part of an order, so it marks every line in it, and each line still counts once", () => {
  const s = sub({ lines: [line({ caseIds: ["c1"], chargebackIds: ["d1"] }), line({ chargebackIds: ["d1"] }), line()] });
  const m = card([s]).metrics.DEFECT_RATE;
  assert.deepEqual([m.numerator, m.denominator], [2, 3]);
  assert.equal(m.records.items.filter((r) => r.id === "d1").length, 1);
});

test("what counts as a defect: the buyer's win, a lost dispute that isn't fraud", () => {
  assert.equal(caseResolvedForBuyer({ status: "RESOLVED", outcome: "REFUND_FULL" }), true);
  assert.equal(caseResolvedForBuyer({ status: "RESOLVED", outcome: "REFUND_PARTIAL" }), true);
  assert.equal(caseResolvedForBuyer({ status: "RESOLVED", outcome: "REPLACEMENT" }), true);
  assert.equal(caseResolvedForBuyer({ status: "RESOLVED", outcome: "NO_REFUND" }), false);
  assert.equal(caseResolvedForBuyer({ status: "RESOLVED", outcome: null }), false);
  assert.equal(caseResolvedForBuyer({ status: "WITHDRAWN", outcome: "REFUND_FULL" }), false);
  assert.equal(caseResolvedForBuyer({ status: "ESCALATED", outcome: null }), false);
  const lost = { stripeStatus: "lost", reason: "product_not_received", lateWinAt: null };
  assert.equal(lostNonFraudChargeback(lost), true);
  assert.equal(lostNonFraudChargeback({ ...lost, reason: "fraudulent" }), false);
  assert.equal(lostNonFraudChargeback({ ...lost, lateWinAt: new Date() }), false);
  assert.equal(lostNonFraudChargeback({ ...lost, stripeStatus: "won" }), false);
  assert.equal(lostNonFraudChargeback({ ...lost, stripeStatus: "under_review" }), false);
  assert.equal(lostNonFraudChargeback({ ...lost, stripeStatus: "warning_closed" }), false);
  assert.equal(lostNonFraudChargeback({ ...lost, stripeStatus: "something_new" }), false);
});

test("a canceled order isn't a line that went ahead, so it can't be a defect or dilute the rate, but it is a paid order", () => {
  const canceled = sub({ status: "CANCELED", canceledBySeller: true, shippedAt: null, lines: [line({ caseIds: ["cx"] })] });
  const c = card([canceled, sub(), sub()]);
  assert.deepEqual([c.metrics.DEFECT_RATE.numerator, c.metrics.DEFECT_RATE.denominator], [0, 2]);
  assert.deepEqual([c.metrics.CANCELLATION.numerator, c.metrics.CANCELLATION.denominator, c.metrics.CANCELLATION.bps], [1, 3, 3333]);
  assert.equal(c.ordersCounted, 3);
});

test("who canceled: the seller's own cancel and an order we canceled for not shipping are the seller's, a buyer's booking cancel and our pending cleanup aren't", () => {
  const goods = { goods: true, status: "CANCELED", bookingStatuses: [] };
  assert.equal(sellerCanceled({ ...goods, canceledBy: "user-1" }), true);
  assert.equal(sellerCanceled({ ...goods, canceledBy: OVERDUE_CANCEL_ACTOR }), true);
  assert.equal(sellerCanceled({ ...goods, canceledBy: "system:market" }), false);
  assert.equal(sellerCanceled({ ...goods, canceledBy: null }), false);
  assert.equal(sellerCanceled({ ...goods, status: "SHIPPED", canceledBy: "user-1" }), false);
  assert.equal(sellerCanceled({ goods: false, status: "CANCELED", canceledBy: "user-1", bookingStatuses: ["CANCELED_BY_SELLER"] }), true);
  assert.equal(sellerCanceled({ goods: false, status: "CANCELED", canceledBy: "user-1", bookingStatuses: ["CANCELED_BY_BUYER"] }), false);
  assert.equal(sellerCanceled({ goods: false, status: "COMPLETED", canceledBy: null, bookingStatuses: ["COMPLETED"] }), false);
});

test("late shipment: after paid plus the handling days, out of what shipped with a promise", () => {
  const paidAt = new Date("2027-02-01T12:00:00Z");
  const due = new Date(paidAt.getTime() + 2 * DAY);
  assert.equal(isLate({ paidAt, handlingDays: 2, shippedAt: due }), false, "exactly on time");
  assert.equal(isLate({ paidAt, handlingDays: 2, shippedAt: new Date(due.getTime() + 1) }), true, "a millisecond late");
  assert.equal(isLate({ paidAt, handlingDays: 2, shippedAt: null }), false);
  assert.equal(isLate({ paidAt, handlingDays: null, shippedAt: new Date(paidAt.getTime() + 99 * DAY) }), false, "no promise, so no lateness");
  const onTime = sub({ paidAt, shippedAt: due });
  const late = sub({ paidAt, shippedAt: new Date(due.getTime() + 1) });
  const noPromise = sub({ paidAt, handlingDays: null, shippedAt: new Date(paidAt.getTime() + 30 * DAY) });
  const notYet = sub({ paidAt, status: "PAID", shippedAt: null });
  const m = card([onTime, late, noPromise, notYet]).metrics.LATE_SHIPMENT;
  assert.deepEqual([m.numerator, m.denominator, m.bps], [1, 2, 5000]);
  assert.deepEqual(m.records.items, [{ kind: "order", id: late.id, orderId: late.orderId }]);
});

test("response time is the middle of the minutes to a first reply, and cases with no reply yet are counted as opened only", () => {
  const at = new Date("2027-02-10T10:00:00Z");
  const reply = (mins) => ({ id: "c" + ++n, simulated: false, openedAt: at, firstSellerReplyAt: mins === null ? null : new Date(at.getTime() + mins * 60_000) });
  const odd = card([sub()], [reply(60), reply(300), reply(120), reply(null)]).metrics.RESPONSE_TIME;
  assert.deepEqual([odd.medianMinutes, odd.answered, odd.opened], [120, 3, 4]);
  const even = card([sub()], [reply(61), reply(120)]).metrics.RESPONSE_TIME;
  assert.equal(even.medianMinutes, 90, "two in the middle: their average, rounded down");
  assert.equal(median([5]), 5);
  assert.equal(median([]), null);
  assert.equal(median([1, 2]), 1);
  const none = card([sub()], [reply(null)]).metrics.RESPONSE_TIME;
  assert.deepEqual([none.medianMinutes, none.answered, none.opened], [null, 0, 1]);
  assert.equal(text.medianText(none), "No replies yet on 1 case");
  // A reply can't be before the case, even if clocks disagree.
  assert.equal(card([sub()], [{ id: "x", simulated: false, openedAt: at, firstSellerReplyAt: new Date(at.getTime() - HOUR) }]).metrics.RESPONSE_TIME.medianMinutes, 0);
});

test("the rating is an average in hundredths with its count, and no reviews means no average", () => {
  assert.deepEqual(ratingFact([]), { available: true, averageHundredths: null, count: 0 });
  assert.deepEqual(ratingFact([{ rating: 5, count: 2 }, { rating: 4, count: 1 }]), { available: true, averageHundredths: 467, count: 3 });
  assert.deepEqual(ratingFact([{ rating: 5, count: 1 }, { rating: 4, count: 7 }]), { available: true, averageHundredths: 413, count: 8 }, "4.125 rounds half up");
  assert.equal(text.ratingText(467), "4.67 out of 5");
  assert.equal(text.ratingText(500), "5.00 out of 5");
  assert.deepEqual([0, 1, 2].map(text.ratingCountText), ["No reviews published", "From 1 review", "From 2 reviews"]);
});

test("a card saved before reviews existed says the rating isn't available rather than showing a number", () => {
  const c = card([sub()]);
  assert.deepEqual(c.metrics.RATING, { available: false });
  assert.equal(text.RATING_NOT_AVAILABLE, "Ratings aren't available yet.");
});

test("period edges: the start is in, the end is out, and the orders are judged on the day they were paid", () => {
  assert.equal(inPeriod(PERIOD.start, PERIOD), true);
  assert.equal(inPeriod(new Date(PERIOD.start.getTime() - 1), PERIOD), false);
  assert.equal(inPeriod(new Date(PERIOD.end.getTime() - 1), PERIOD), true);
  assert.equal(inPeriod(PERIOD.end, PERIOD), false);
  assert.equal(inPeriod(null, PERIOD), false);
  const subs = [
    sub({ paidAt: new Date(PERIOD.start.getTime() - 1) }),
    sub({ paidAt: PERIOD.start }),
    sub({ paidAt: new Date(PERIOD.end.getTime() - 1) }),
    sub({ paidAt: PERIOD.end }),
  ];
  assert.equal(card(subs).ordersCounted, 2);
  // Cases are judged on the day they were opened.
  const mk = (openedAt) => ({ id: "c" + ++n, simulated: false, openedAt, firstSellerReplyAt: null });
  assert.equal(card([sub()], [mk(PERIOD.start), mk(new Date(PERIOD.start.getTime() - 1)), mk(PERIOD.end), mk(new Date(PERIOD.end.getTime() - 1))]).metrics.RESPONSE_TIME.opened, 2);
});

test("the rolling period is the 90 whole days before today on the seller's calendar, whatever hour it is run", () => {
  const morning = rollingPeriod(new Date("2027-03-15T01:00:00Z"), "UTC");
  const night = rollingPeriod(new Date("2027-03-15T23:59:59.999Z"), "UTC");
  assert.deepEqual([morning.start.toISOString(), morning.end.toISOString()], ["2026-12-15T00:00:00.000Z", "2027-03-15T00:00:00.000Z"]);
  assert.deepEqual([night.start.getTime(), night.end.getTime()], [morning.start.getTime(), morning.end.getTime()]);
  assert.equal(morning.end.getTime() - morning.start.getTime(), 90 * DAY);
  assert.deepEqual([rollingPeriod(new Date("2027-03-16T00:00:00Z"), "UTC").end.toISOString()], ["2027-03-16T00:00:00.000Z"]);
});

test("time zones: the same instant is a different day for different sellers, and the clocks changing doesn't shorten the 90 days", () => {
  const now = new Date("2027-03-15T03:00:00Z");
  assert.equal(localDay(now, "UTC"), "2027-03-15");
  assert.equal(localDay(now, "America/Los_Angeles"), "2027-03-14");
  assert.equal(localDay(now, "Pacific/Auckland"), "2027-03-15");
  const la = rollingPeriod(now, "America/Los_Angeles");
  const utc = rollingPeriod(now, "UTC");
  assert.equal(la.end.toISOString(), "2027-03-14T08:00:00.000Z", "midnight Mar 14 in Los Angeles is still on winter time");
  assert.equal(utc.end.toISOString(), "2027-03-15T00:00:00.000Z");
  // New York changes its clocks on 14 March 2027: 90 calendar days there is an hour short of 90 times 24 hours.
  const ny = rollingPeriod(new Date("2027-03-15T15:00:00Z"), "America/New_York");
  assert.equal(ny.end.toISOString(), "2027-03-15T04:00:00.000Z");
  assert.equal(ny.start.toISOString(), "2026-12-15T05:00:00.000Z");
  assert.equal(ny.end.getTime() - ny.start.getTime(), 90 * DAY - HOUR);
  // An order paid at 11pm New York on the last day belongs to that day's period, and one at 12:30am the next does not.
  assert.equal(inPeriod(new Date("2027-03-15T03:59:00Z"), ny), true);
  assert.equal(inPeriod(new Date("2027-03-15T04:30:00Z"), ny), false);
  assert.equal(dayStart("2027-07-01", "Asia/Kolkata").toISOString(), "2027-06-30T18:30:00.000Z");
  assert.equal(dayStart("2027-07-01", "Not/AZone").toISOString(), dayStart("2027-07-01", "America/New_York").toISOString(), "an unknown zone falls back to the default");
  assert.equal(text.periodText(ny.start.toISOString(), ny.end.toISOString(), "America/New_York"), "15 Dec 2026 to 14 Mar 2027");
  assert.equal(text.periodText(ny.start.toISOString(), ny.end.toISOString(), "Pacific/Honolulu"), "14 Dec 2026 to 14 Mar 2027");
});

test("a day starts at its first instant in every zone, also where the clocks go forward at midnight and there is no midnight", () => {
  assert.equal(dayStart("2025-03-09", "America/Havana").toISOString(), "2025-03-09T05:00:00.000Z");
  assert.equal(localDay(dayStart("2025-09-07", "America/Santiago"), "America/Santiago"), "2025-09-07");
  const zones = ["America/New_York", "America/Sao_Paulo", "Africa/Cairo", "Australia/Lord_Howe", "Asia/Kathmandu", "America/Havana", "America/Santiago", "Asia/Beirut", "Pacific/Apia", "Pacific/Kiritimati", "America/Asuncion", "Pacific/Chatham", "Europe/London", "UTC", "Asia/Gaza", "America/St_Johns"];
  const wrong = [];
  for (const tz of zones) {
    for (let d = 0; d < 800; d++) {
      const day = shiftDay("2025-01-01", d);
      const at = dayStart(day, tz);
      if (localDay(at, tz) !== day || localDay(new Date(at.getTime() - 1), tz) !== shiftDay(day, -1)) wrong.push(tz + " " + day + " " + at.toISOString());
    }
  }
  assert.deepEqual(wrong, []);
});

test("calendar arithmetic: days and months, including the ones a month doesn't have", () => {
  assert.equal(shiftDay("2027-03-01", -1), "2027-02-28");
  assert.equal(shiftDay("2028-03-01", -1), "2028-02-29");
  assert.equal(shiftMonths("2028-02-29", -12), "2027-02-28");
  assert.equal(shiftMonths("2027-03-31", -1), "2027-02-28");
  assert.equal(shiftMonths("2027-01-15", -12), "2026-01-15");
  const y = yearPeriod(new Date("2027-03-15T15:00:00Z"), "UTC");
  assert.equal(y.start.toISOString(), "2026-03-15T00:00:00.000Z");
  assert.equal(inPeriod(new Date("2027-03-15T15:00:00Z"), y), true, "now is in the year");
});

test("test orders: left out when there are real ones, counted and badged when every order was a test", () => {
  const real = sub();
  const fake = sub({ simulated: true, lines: [line({ caseIds: ["cs"] })] });
  const mixed = card([real, fake, fake]);
  assert.deepEqual([mixed.ordersCounted, mixed.simulatedOnly, mixed.metrics.DEFECT_RATE.numerator], [1, false, 0]);
  const only = card([fake, fake]);
  assert.deepEqual([only.ordersCounted, only.simulatedOnly, only.metrics.DEFECT_RATE.numerator, only.metrics.DEFECT_RATE.denominator], [2, true, 2, 2]);
  assert.deepEqual(pickOrders([]), { picked: [], simulatedOnly: false });
  // The rule is judged on orders paid in the period: a real order from last year doesn't un-badge this period.
  const old = sub({ paidAt: new Date("2026-01-01T00:00:00Z") });
  assert.equal(card([old, fake]).simulatedOnly, true);
  // Test cases are left out of the response time while real orders are counted, and counted when everything is a test.
  const tc = { id: "tc", simulated: true, openedAt: new Date("2027-02-10T10:00:00Z"), firstSellerReplyAt: null };
  assert.equal(card([real], [tc]).metrics.RESPONSE_TIME.opened, 0);
  assert.equal(card([fake], [tc]).metrics.RESPONSE_TIME.opened, 1);
});

test("records are listed once each, up to a limit, and the rest are counted", () => {
  const many = Array.from({ length: MAX_RECORDS + 7 }, () => sub({ status: "CANCELED", canceledBySeller: true }));
  const m = card(many).metrics.CANCELLATION;
  assert.equal(m.numerator, MAX_RECORDS + 7);
  assert.equal(m.records.items.length, MAX_RECORDS);
  assert.equal(m.records.more, 7);
});

test("under the minimum number of orders a page is sent no numbers at all", () => {
  const six = Array.from({ length: 6 }, () => sub({ lines: [line({ caseIds: ["cc"] })] }));
  const c = card(six, [{ id: "c1", simulated: false, openedAt: new Date("2027-02-10T10:00:00Z"), firstSellerReplyAt: new Date("2027-02-10T11:00:00Z") }]);
  const p = { metrics: ["DEFECT_RATE", "LATE_SHIPMENT", "RESPONSE_TIME", "CANCELLATION", "RATING"], minOrders: 10, defectTargetBps: 100 };
  const few = showCard(c, p);
  assert.deepEqual([few.enough, few.minOrders, few.ordersCounted, few.metrics], [false, 10, 6, {}]);
  assert.ok(!JSON.stringify(few).includes("numerator") && !JSON.stringify(few).includes("records"));
  assert.equal(showCard(c, { ...p, minOrders: 6 }).enough, true, "exactly the minimum is enough");
  assert.equal(showCard(c, { ...p, minOrders: 7 }).enough, false);
  assert.deepEqual(Object.keys(showCard(c, { ...p, minOrders: 1, metrics: ["CANCELLATION"] }).metrics), ["CANCELLATION"]);
  assert.equal(text.NOT_ENOUGH, "Not enough orders yet");
  assert.equal(text.notEnoughDetail(6, 10), "6 of 10 orders so far. A score shows once there are 10.");
});

// ---- The 12-month counter ----

const part = (over = {}) => ({ paidAt: new Date("2027-02-01T00:00:00Z"), simulated: false, status: "DELIVERED", physicalGrossCents: 2500, physicalLines: 1, ...over });
const YEAR = { start: new Date("2026-03-15T00:00:00Z"), end: new Date("2027-03-15T00:00:01Z") };

test("the INFORM counter: physical goods only, one sale per paid part, and test, canceled and refunded orders left out", () => {
  const parts = [part(), part(), part({ simulated: true }), part({ status: "CANCELED" }), part({ status: "REFUNDED" }), part({ physicalLines: 0, physicalGrossCents: 0 }), part({ paidAt: new Date("2026-03-14T23:59:59Z") }), part({ paidAt: YEAR.start })];
  assert.deepEqual(informCount(parts, YEAR), { sales: 3, grossCents: 7500 });
});

test("the INFORM warning starts at 75% of both numbers, is off while either is unset, and never needs more than the thresholds", () => {
  const t = { salesCount: 200, grossCents: 500000 };
  assert.equal(informLevel({ sales: 149, grossCents: 400000 }, t), "below");
  assert.equal(informLevel({ sales: 150, grossCents: 375000 }, t), "near", "exactly 75% of each");
  assert.equal(informLevel({ sales: 150, grossCents: 374999 }, t), "below", "a cent short on the amount");
  assert.equal(informLevel({ sales: 149, grossCents: 500000 }, t), "below", "one number alone isn't enough");
  assert.equal(informLevel({ sales: 199, grossCents: 499999 }, t), "near");
  assert.equal(informLevel({ sales: 200, grossCents: 500000 }, t), "reached");
  assert.equal(informLevel({ sales: 900, grossCents: 9_000_000 }, t), "reached");
  assert.equal(informLevel({ sales: 900, grossCents: 9_000_000 }, { salesCount: null, grossCents: 500000 }), "off");
  assert.equal(informLevel({ sales: 900, grossCents: 9_000_000 }, { salesCount: 200, grossCents: null }), "off");
  assert.equal(informLevel({ sales: 900, grossCents: 9_000_000 }, { salesCount: null, grossCents: null }), "off");
  assert.equal(informLevel({ sales: 0, grossCents: 0 }, { salesCount: 100, grossCents: 100 }), "below");
});

test("the INFORM wording says to check, never that the law applies", () => {
  for (const level of ["near", "reached"]) {
    const w = text.informWarning(level);
    assert.match(w, /Check whether this applies\.$/);
    assert.match(w, /may matter/);
    assert.doesNotMatch(w, /\b(is required|must|violat|you are subject|applies to this seller)\b/i);
  }
  assert.equal(text.informWarning("below"), null);
  assert.equal(text.informWarning("off"), null);
  assert.equal(text.informLine({ sales: 1, grossCents: 123456 }), "1 sale of physical goods, $1,234 gross, in the last 12 months.");
});

// ---- Overdue orders and the sweep ----

const paidAt = new Date("2027-02-01T12:00:00Z");
const part2 = (over = {}) => ({ status: "PAID", goods: true, paidAt, handlingDays: 2, shippedAt: null, trackingNumber: null, ...over });
const dueAt = new Date(paidAt.getTime() + 2 * DAY);

test("overdue means paid, still to ship, past handling time and no tracking number, and a tracking number always ends it", () => {
  assert.equal(isOverdue(part2(), new Date(dueAt.getTime() + 1)), true);
  assert.equal(isOverdue(part2(), dueAt), false, "on the last moment it isn't late yet");
  assert.equal(isOverdue(part2({ status: "ACCEPTED" }), new Date(dueAt.getTime() + 1)), true);
  const late = new Date(dueAt.getTime() + 30 * DAY);
  assert.equal(isOverdue(part2({ trackingNumber: "1Z999" }), late), false, "a tracking number, even on an order whose status didn't move");
  assert.equal(isOverdue(part2({ shippedAt: dueAt }), late), false);
  for (const status of ["PENDING", "SHIPPED", "DELIVERED", "COMPLETED", "CANCELED", "REFUNDED"]) assert.equal(isOverdue(part2({ status }), late), false, status);
  assert.equal(isOverdue(part2({ goods: false }), late), false, "a booking has no handling time");
  assert.equal(isOverdue(part2({ handlingDays: null }), late), false);
  assert.equal(isOverdue(part2({ paidAt: null }), late), false);
});

test("the sweep warns first, waits out the warning, cancels last, and leaves anything blocked for a person", () => {
  const now = new Date("2027-03-01T00:00:00Z");
  const warnedAt = new Date("2027-02-28T00:00:00Z");
  const base = { overdue: true, blocked: null, warnedAt: null, cancelAfter: null, now };
  assert.equal(sweepStep(base), "warn");
  assert.equal(sweepStep({ ...base, warnedAt, cancelAfter: new Date(now.getTime() + 1) }), "wait");
  assert.equal(sweepStep({ ...base, warnedAt, cancelAfter: now }), "cancel");
  assert.equal(sweepStep({ ...base, warnedAt, cancelAfter: new Date(now.getTime() - HOUR) }), "cancel");
  assert.equal(sweepStep({ ...base, overdue: false, warnedAt, cancelAfter: now }), "none", "shipped since the warning");
  assert.equal(sweepStep({ ...base, blocked: "It is under review.", warnedAt, cancelAfter: now }), "skip");
  assert.equal(sweepStep({ ...base, blocked: "Its payout is on hold." }), "skip", "no warning for one a person has to look at");
  assert.equal(cancelAfterOf(warnedAt, 48).toISOString(), "2027-03-02T00:00:00.000Z");
  const none = { underReview: false, openHold: false, openCase: false, refundedCents: 0, refundInFlight: false };
  assert.equal(cancelBlock(none), null);
  for (const [k, v] of [["underReview", true], ["openHold", true], ["openCase", true], ["refundInFlight", true], ["refundedCents", 1]]) assert.ok(cancelBlock({ ...none, [k]: v }), k);
});

// ---- The words ----

test("the words are plain: no dashes for a pause, no escrow, and nothing that judges a person", () => {
  const all = [
    ...Object.values(text.METRIC_TEXT).flatMap((m) => [m.label, m.unit, m.help]),
    text.NOT_ENOUGH, text.RATING_NOT_AVAILABLE, text.SIMULATED_ONLY, text.NO_AUTO_CHANGE, text.SCORECARDS_OFF, text.SELLER_SCORECARD_OFF, text.OVERDUE_INTRO, text.OVERDUE_EMPTY,
    text.AUTO_CANCEL_REASON, text.warningSubject, text.warningBody(1), text.warningBody(48), text.notEnoughDetail(1, 10), text.informLine({ sales: 2, grossCents: 100 }),
    text.informWarning("near"), text.informWarning("reached"), text.medianText({ medianMinutes: 90, answered: 2, opened: 3 }), text.rateText({ numerator: 1, denominator: 3, bps: 3333 }, "orders"),
  ];
  for (const s of all) {
    assert.doesNotMatch(s, /[\u2013\u2014]/, "no en or em dash: " + s);
    assert.doesNotMatch(s, /escrow/i, s);
    assert.doesNotMatch(s, /\b(bad|penal\w*|punish\w*|fail(ed|ing)? seller|blacklist\w*|demerit)\b/i, s);
  }
  assert.match(text.NO_AUTO_CHANGE, /never changes a seller's tier, payout reserve, listings or status/);
});

test("numbers read the way a person says them", () => {
  assert.equal(text.percentText(130), "1.3%");
  assert.equal(text.percentText(100), "1%");
  assert.equal(text.percentText(0), "0%");
  assert.equal(text.percentText(10000), "100%");
  assert.equal(text.rateText({ numerator: 2, denominator: 150, bps: 133 }, "order lines"), "2 of 150 order lines (1.3%)");
  assert.equal(text.durationText(1), "1 minute");
  assert.equal(text.durationText(45), "45 minutes");
  assert.equal(text.durationText(60), "1 hour");
  assert.equal(text.durationText(90), "1.5 hours");
  assert.equal(text.durationText(210), "3.5 hours");
  assert.equal(text.durationText(60 * 72), "3 days");
  assert.equal(text.targetText(99, 100), "Under the 1% target.");
  assert.equal(text.targetText(100, 100), "At or over the 1% target.");
  assert.equal(text.targetText(null, 100), null);
});

test("links: an admin gets admin pages, a seller gets only their own pages with their own id, and ids are escaped", () => {
  const recs = [{ kind: "order", id: "s1", orderId: "o1" }, { kind: "case", id: "c1" }, { kind: "chargeback", id: "d 1/x" }];
  assert.deepEqual(recs.map((r) => text.recordHref(r, "admin", "sellerA")), ["/admin/market/orders/o1", "/admin/market/cases/c1", "/admin/market/chargebacks/d%201%2Fx"]);
  assert.deepEqual(recs.map((r) => text.recordHref(r, "seller", "sellerA")), [
    "/account/seller/orders/s1?sellerId=sellerA", "/account/seller/cases/c1?sellerId=sellerA", "/account/seller/chargebacks/d%201%2Fx?sellerId=sellerA",
  ]);
  for (const r of recs) assert.ok(!text.recordHref(r, "seller", "sellerA").startsWith("/admin"));
});

// ---- The policy values ----

test("scorecards, canceling and the INFORM numbers each wait for their own policy value, and the recommendations are shown but never used", () => {
  const { POLICY_DEFS, parsePolicy, readPolicy, policyKey } = policy;
  for (const k of ["sla.cancelGraceHours", "inform.salesCount", "inform.grossCents"]) {
    assert.ok(POLICY_DEFS[k], k);
    assert.equal(POLICY_DEFS[k].keepsOff.sprint, "M5g");
    assert.equal(parsePolicy(k, POLICY_DEFS[k].recommended).ok, true, k);
    assert.deepEqual(readPolicy([], k), { configured: false }, "unset is not the recommended value: " + k);
  }
  assert.equal(POLICY_DEFS["sla.autoCancel"].recommended, "0");
  assert.deepEqual(readPolicy([], "sla.autoCancel"), { configured: false });
  assert.equal(POLICY_DEFS["inform.salesCount"].recommended, "200");
  assert.equal(POLICY_DEFS["inform.grossCents"].recommended, "500000");
  assert.equal(parsePolicy("sla.cancelGraceHours", "0").ok, false);
  assert.equal(parsePolicy("sla.cancelGraceHours", "721").ok, false);
  assert.equal(parsePolicy("inform.salesCount", "0").ok, false);
  assert.equal(readPolicy([{ key: policyKey("sla.autoCancel"), value: "1" }], "sla.autoCancel").value, true);
  assert.equal(readPolicy([{ key: policyKey("sla.autoCancel"), value: "0" }], "sla.autoCancel").value, false);
});

// ---- The routes refuse anyone who isn't an admin before touching anything ----

const throwingDb = new Proxy({}, { get: () => { throw new Error("the database was touched before the caller was checked"); } });
async function call(route, session, req = {}) {
  const stubs = { "@/lib/db": { db: throwingDb }, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => session } };
  const handler = loadServer("src/pages/api/admin/market/" + (route === "scorecards" ? "scorecards/index" : route) + ".ts", stubs).default;
  const res = { statusCode: 200, body: undefined, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ method: "GET", headers: {}, query: {}, ...req }, res);
  return res;
}

test("the scorecard and overdue routes are for admins: a seller, a member and no one at all get a 403 and the database is never read", async () => {
  const sessions = [null, { user: { id: "u1", email: "m@example.test" } }, { user: { id: "u2", email: "s@example.test", role: "PROVIDER", adminRole: "NONE" } }, { user: { id: "u3", email: "s@example.test", adminRole: null } }];
  for (const route of ["scorecards", "overdue"]) for (const s of sessions) assert.equal((await call(route, s)).statusCode, 403, route);
  assert.equal((await call("scorecards", sessions[2], { query: { sellerId: "someone-else" } })).statusCode, 403);
  assert.equal((await call("scorecards/run", sessions[2], { method: "POST" })).statusCode, 403);
  assert.equal((await call("scorecards/run", sessions[1], { method: "POST" })).statusCode, 403);
});

test("the routes only answer the methods they are for", async () => {
  const admin = { user: { id: "a1", email: "a@example.test", adminRole: "ADMIN" } };
  for (const [route, method] of [["scorecards", "POST"], ["scorecards", "DELETE"], ["overdue", "POST"], ["scorecards/run", "GET"], ["scorecards/run", "PUT"]]) {
    const r = await call(route, admin, { method });
    assert.equal(r.statusCode, 405, route + " " + method);
  }
});

// ---- The nightly job ----

test("the nightly job is registered once in the cron handler and once in vercel.json", async () => {
  const fs = await import("node:fs");
  const cron = fs.readFileSync(new URL("../../src/pages/api/cron.ts", import.meta.url), "utf8");
  assert.equal([...cron.matchAll(/"market-scorecards":\s*runMarketScorecards/g)].length, 1);
  assert.match(cron, /import \{ runScorecards \} from "@\/lib\/market\/scorecard"/);
  assert.match(cron, /import \{ runOverdueSweep \} from "@\/lib\/market\/scorecard-sweep"/);
  const entries = JSON.parse(fs.readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons.filter((c) => c.path === "/api/cron?job=market-scorecards");
  assert.equal(entries.length, 1);
  assert.match(entries[0].schedule, /^\d+ \d+ \* \* \*$/, "once a day");
});

test("the new pages and routes are each in the route audit once", async () => {
  const fs = await import("node:fs");
  const audit = fs.readFileSync(new URL("../../scripts/audit-v62-routes.mjs", import.meta.url), "utf8");
  for (const route of ["/admin/market/scorecards", "/admin/market/scorecards/[sellerId]", "/admin/market/overdue", "/account/seller/performance", "/api/admin/market/scorecards", "/api/admin/market/scorecards/run", "/api/admin/market/overdue"]) {
    assert.equal(audit.split('"' + route + '"').length - 1, 1, route);
  }
});
