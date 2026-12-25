// Slot times, hours and service addresses (SP-M4a). Pure, no database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const s = await loadTs("src/lib/market/slots-core.ts");
const a = await loadTs("src/lib/market/availability-core.ts");
const addr = await loadTs("src/lib/market/service-address.ts");

const NY = "America/New_York", LA = "America/Los_Angeles", KOLKATA = "Asia/Kolkata";
const every = (startMinute, endMinute) => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMinute, endMinute, active: true }));
const LONG_AGO = new Date("2026-01-01T00:00:00Z");
const gen = (o) => s.generateSlots({ rules: every(540, 720), exceptions: [], existingBookings: [], durationMinutes: 60, leadTimeHours: 0, tz: NY, now: LONG_AGO, to: o.from, ...o });
const starts = (o) => gen(o).slots.map((x) => x.startAt.toISOString());
const wall = (tz, iso) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

test("an ordinary day: back to back from opening, and the last visit ends by closing", () => {
  assert.deepEqual(starts({ from: "2027-01-11" }), ["2027-01-11T14:00:00.000Z", "2027-01-11T15:00:00.000Z", "2027-01-11T16:00:00.000Z"]);
  assert.deepEqual(starts({ from: "2027-01-11", durationMinutes: 90 }), ["2027-01-11T14:00:00.000Z", "2027-01-11T15:30:00.000Z"]);
  assert.equal(starts({ from: "2027-01-11", durationMinutes: 180 }).length, 1);
  assert.equal(starts({ from: "2027-01-11", durationMinutes: 181 }).length, 0);
});

test("the week the clocks change, 9:00 stays 9:00 on the wall", () => {
  for (const [from, to] of [["2027-03-11", "2027-03-17"], ["2027-11-04", "2027-11-10"]]) {
    const list = starts({ from, to });
    assert.equal(list.length, 21);
    assert.deepEqual([...new Set(list.map((i) => wall(NY, i)))], ["09:00", "10:00", "11:00"]);
  }
  assert.equal(starts({ from: "2027-03-13" })[0], "2027-03-13T14:00:00.000Z");
  assert.equal(starts({ from: "2027-03-14" })[0], "2027-03-14T13:00:00.000Z");
  assert.equal(starts({ from: "2027-11-06" })[0], "2027-11-06T13:00:00.000Z");
  assert.equal(starts({ from: "2027-11-07" })[0], "2027-11-07T14:00:00.000Z");
});

test("spring forward: a start in the skipped hour isn't offered, and closing time still holds", () => {
  // March 14, 2027 in New York: 1:59 is followed by 3:00.
  assert.deepEqual(starts({ from: "2027-03-14", rules: every(60, 300) }), ["2027-03-14T06:00:00.000Z", "2027-03-14T07:00:00.000Z", "2027-03-14T08:00:00.000Z"]);
  assert.deepEqual(starts({ from: "2027-03-14", rules: every(60, 300) }).map((i) => wall(NY, i)), ["01:00", "03:00", "04:00"]);
  // 1:30 for an hour really ends at 3:30, half an hour after a 3:00 closing.
  assert.deepEqual(starts({ from: "2027-03-14", rules: every(90, 180) }), []);
  assert.deepEqual(starts({ from: "2027-03-15", rules: every(90, 180) }).length, 1);
  // Open only during the hour that doesn't happen.
  assert.deepEqual(starts({ from: "2027-03-14", rules: every(120, 180), durationMinutes: 15 }), []);
  // Opening in the gap: 2:30 and 2:45 are skipped, 3:00 is real.
  assert.deepEqual(starts({ from: "2027-03-14", rules: every(150, 210), durationMinutes: 15 }), ["2027-03-14T07:00:00.000Z", "2027-03-14T07:15:00.000Z"]);
});

test("fall back: a start the clock shows twice is offered once, the first time, at full length", () => {
  // November 7, 2027 in New York: 1:00 to 1:59 happens twice.
  const list = gen({ from: "2027-11-07", rules: every(0, 240) }).slots;
  assert.deepEqual(list.map((x) => x.startAt.toISOString()), ["2027-11-07T04:00:00.000Z", "2027-11-07T05:00:00.000Z", "2027-11-07T07:00:00.000Z", "2027-11-07T08:00:00.000Z"]);
  assert.deepEqual(list.map((x) => wall(NY, x.startAt)), ["00:00", "01:00", "02:00", "03:00"]);
  for (const x of list) assert.equal(x.endAt - x.startAt, 3_600_000);
  assert.deepEqual(starts({ from: "2027-11-07", rules: every(90, 120), durationMinutes: 30 }), ["2027-11-07T05:30:00.000Z"]);
  // Closing at 1:30 means the first 1:30.
  assert.equal(starts({ from: "2027-11-07", rules: every(60, 90), durationMinutes: 31 }).length, 0);
});

test("a zone that isn't a whole number of hours off, and one whose clocks change at midnight", () => {
  assert.deepEqual(starts({ from: "2027-03-14", tz: KOLKATA }), ["2027-03-14T03:30:00.000Z", "2027-03-14T04:30:00.000Z", "2027-03-14T05:30:00.000Z"]);
  // Lord Howe Island moves by half an hour: April 4, 2027, 2:00 goes back to 1:30.
  const howe = gen({ from: "2027-04-04", tz: "Australia/Lord_Howe", rules: every(60, 180), durationMinutes: 30 }).slots;
  assert.deepEqual(howe.map((x) => wall("Australia/Lord_Howe", x.startAt)), ["01:00", "01:30", "02:00", "02:30"]);
  assert.equal(new Set(howe.map((x) => x.startAt.getTime())).size, 4);
  // Santiago skips midnight itself in September.
  const day = "2027-09-05";
  const santiago = starts({ from: day, tz: "America/Santiago", rules: every(0, 180) });
  assert.deepEqual(santiago.map((i) => wall("America/Santiago", i)), ["01:00", "02:00"]);
});

test("a Saturday exception for a Pacific seller lands on their Saturday", () => {
  // 8 PM Saturday in Los Angeles is already Sunday in UTC.
  const rules = every(1200, 1320);
  const closed = [{ date: "2027-01-09", closed: true, startMinute: null, endMinute: null }];
  assert.equal(new Date("2027-01-09T12:00:00Z").getUTCDay(), 6);
  assert.deepEqual(starts({ from: "2027-01-08", to: "2027-01-10", tz: LA, rules, exceptions: closed }),
    ["2027-01-09T04:00:00.000Z", "2027-01-09T05:00:00.000Z", "2027-01-11T04:00:00.000Z", "2027-01-11T05:00:00.000Z"]);
  // Different hours replace the weekly ones, even on a day that's normally closed.
  const custom = [{ date: "2027-01-09", closed: false, startMinute: 600, endMinute: 660 }];
  assert.deepEqual(starts({ from: "2027-01-09", tz: LA, rules, exceptions: custom }), ["2027-01-09T18:00:00.000Z"]);
  assert.deepEqual(starts({ from: "2027-01-09", tz: LA, rules: [], exceptions: custom }), ["2027-01-09T18:00:00.000Z"]);
});

test("nothing in the past or inside the lead time", () => {
  const from = "2027-01-11"; // 9, 10 and 11 AM are 14:00, 15:00 and 16:00 UTC
  assert.equal(starts({ from, now: new Date("2027-01-11T14:00:00Z") }).length, 2, "a visit can't start this instant");
  assert.equal(starts({ from, now: new Date("2027-01-11T13:59:59Z") }).length, 3);
  assert.deepEqual(starts({ from, now: new Date("2027-01-11T13:00:00Z"), leadTimeHours: 2 }), ["2027-01-11T15:00:00.000Z", "2027-01-11T16:00:00.000Z"], "exactly the lead time is enough");
  assert.equal(starts({ from, now: new Date("2027-01-11T13:00:01Z"), leadTimeHours: 2 }).length, 1);
  assert.equal(starts({ from, now: new Date("2027-01-12T00:00:00Z") }).length, 0);
  // Lead time is real hours, so it isn't an hour out over a clock change.
  assert.equal(starts({ from: "2027-03-14", now: new Date("2027-03-13T13:00:00Z"), leadTimeHours: 24 }).length, 3);
  assert.equal(starts({ from: "2027-03-14", now: new Date("2027-03-13T13:00:01Z"), leadTimeHours: 24 }).length, 2);
});

test("bookings that take the seller's time block what they overlap, and nothing else", () => {
  const b = (from, to, status = "CONFIRMED") => ({ startAt: new Date("2027-01-11T" + from + ":00Z"), endAt: new Date("2027-01-11T" + to + ":00Z"), status, buyerId: "someone", serviceAddress: { line1: "x" } });
  const left = (...existingBookings) => starts({ from: "2027-01-11", existingBookings }).map((i) => i.slice(11, 16));
  assert.deepEqual(left(b("15:00", "16:00")), ["14:00", "16:00"], "the visits before and after are fine");
  assert.deepEqual(left(b("14:30", "15:30")), ["16:00"]);
  assert.deepEqual(left(b("13:00", "18:00")), []);
  for (const st of ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE"]) assert.equal(left(b("15:00", "16:00", st)).length, 2, st);
  for (const st of ["UNPAID_BALANCE", "COMPLETED", "CANCELED_BY_BUYER", "CANCELED_BY_SELLER", "NO_SHOW", "EXPIRED"]) assert.equal(left(b("15:00", "16:00", st)).length, 3, st);
  const r = gen({ from: "2027-01-11", existingBookings: [b("15:00", "16:00")] });
  assert.deepEqual(Object.keys(r).sort(), ["more", "slots", "timezone"]);
  for (const x of r.slots) assert.deepEqual(Object.keys(x).sort(), ["endAt", "startAt"]);
});

test("the range and the number of slots are capped, and bad input is refused", () => {
  const r = gen({ from: "2027-01-01", to: "2028-01-01", rules: every(540, 600) });
  assert.equal(r.slots.length, s.MAX_SLOT_DAYS);
  assert.equal(r.more, false);
  const many = gen({ from: "2027-01-01", to: "2027-03-01", rules: every(0, 1440), durationMinutes: 1 });
  assert.deepEqual([many.slots.length, many.more], [s.MAX_SLOTS, true]);
  assert.equal(gen({ from: "2027-01-12", to: "2027-01-11" }).slots.length, 0);
  assert.throws(() => gen({ from: "2027-02-30" }), RangeError);
  assert.throws(() => gen({ from: "2027-01-11", durationMinutes: 0 }), RangeError);
  assert.equal(s.parseDay("2027-2-3"), null);
  assert.equal(starts({ from: "2027-01-11", rules: every(0, 1440), durationMinutes: 1440 }).length, 1, "a whole day fits");
  assert.equal(starts({ from: "2027-01-11", rules: every(540, 720).map((x) => ({ ...x, active: false })) }).length, 0);
});

test("the listing's own cancellation cutoff wins, zero included", () => {
  assert.equal(s.effectiveCancelFreeHours(null, 48), 48);
  assert.equal(s.effectiveCancelFreeHours(24, 48), 24);
  assert.equal(s.effectiveCancelFreeHours(0, 48), 0);
});

test("hours: start before end, no overlap on a weekday, and times read both ways", () => {
  const rule = (o) => a.ruleSchema.safeParse({ weekday: 1, startMinute: 540, endMinute: 720, ...o }).success;
  assert.ok(rule({}) && rule({ startMinute: 0, endMinute: 1440 }));
  for (const bad of [{ endMinute: 540 }, { endMinute: 500 }, { weekday: 7 }, { weekday: -1 }, { endMinute: 1441 }, { startMinute: -1 }, { startMinute: 9.5 }, { sellerId: "x" }]) assert.ok(!rule(bad), JSON.stringify(bad));
  const on = (startMinute, endMinute, o = {}) => ({ weekday: 1, startMinute, endMinute, active: true, ...o });
  assert.ok(a.clashingRule(on(600, 700), [on(540, 601)]));
  assert.ok(a.clashingRule(on(500, 800), [on(540, 601)]));
  assert.equal(a.clashingRule(on(720, 900), [on(540, 720)]), null, "back to back");
  assert.equal(a.clashingRule(on(540, 720), [on(540, 720, { weekday: 2 })]), null);
  assert.equal(a.clashingRule(on(540, 720), [on(540, 720, { active: false })]), null);
  assert.equal(a.clashingRule(on(540, 720, { active: false }), [on(540, 720)]), null);

  const ex = (o) => a.exceptionSchema.safeParse({ date: "2027-01-09", closed: true, ...o }).success;
  assert.ok(ex({}) && ex({ closed: false, startMinute: 540, endMinute: 600 }));
  for (const bad of [{ date: "2027-02-30" }, { startMinute: 540, endMinute: 600 }, { closed: false }, { closed: false, startMinute: 540 }, { closed: false, startMinute: 600, endMinute: 600 }]) assert.ok(!ex(bad), JSON.stringify(bad));

  assert.deepEqual([a.parseTime("09:30"), a.parseTime("00:00"), a.parseTime("00:00", true), a.parseTime(""), a.parseTime("24:00")], [570, 0, 1440, null, null]);
  for (const m of [0, 570, 1439]) assert.equal(a.parseTime(a.timeInput(m)), m);
  assert.equal(a.parseTime(a.timeInput(1440), true), 1440);
  assert.equal(a.hoursText(0, 1440), "12:00 AM to midnight");
  assert.equal(a.hoursText(720, 1020), "12:00 PM to 5:00 PM");
  assert.equal(a.dateText("2027-01-09"), "Saturday, January 9, 2027");
  assert.deepEqual(a.weekSummary([on(540, 720), on(780, 840), on(0, 60, { weekday: 2, active: false })]), { days: 1, minutes: 240 });
  assert.equal(a.servicesTooLong([on(540, 720)], [{ durationMinutes: 180 }, { durationMinutes: 181 }]).length, 1);
  assert.equal(a.servicesTooLong([], [{ durationMinutes: 60 }]).length, 0);
  assert.equal(s.zoneLabel(LA), "Pacific Time");
});

test("a service address: the county is asked for, never guessed", () => {
  const area = (...t) => ({ territories: t.map((x) => ({ territory: { status: "ACTIVE", state: "PA", county: null, city: null, zip: null, ...x } })) });
  const county = area({ scope: "COUNTY", county: "Cumberland County" });
  const home = { line1: "12 Main St", city: "Carlisle", state: "PA", zip: "17013" };
  const code = (l, o) => { const r = addr.validateServiceAddress(l, { ...home, ...o }); return r.ok ? "ok" : r.code; };

  assert.equal(addr.asksForCounty(county), true);
  assert.equal(addr.asksForCounty(area({ scope: "STATE" })), false);
  assert.equal(addr.asksForCounty(area({ scope: "COUNTY", county: "Cumberland County", status: "INACTIVE" })), false);
  assert.equal(code(county, {}), "county_needed");
  assert.equal(code(county, { county: "  " }), "county_needed");
  assert.equal(code(county, { county: "Cumberlandd" }), "county_unknown");
  assert.equal(code(county, { county: "York" }), "outside_area");
  assert.equal(code(county, { state: "NJ", county: "Cumberland" }), "outside_area", "same name, other state");
  assert.equal(code(county, { state: "OH" }), "outside_area", "no point asking for a county there");
  assert.deepEqual(addr.validateServiceAddress(county, { ...home, state: "Pennsylvania", county: "cumberland", line2: "" }),
    { ok: true, address: { line1: "12 Main St", line2: null, city: "Carlisle", state: "PA", zip: "17013", county: "Cumberland County" } });
  // Another territory already covers it.
  assert.equal(code(area({ scope: "COUNTY", county: "York County" }, { scope: "ZIP", zip: "17013" }), {}), "ok");
  assert.equal(code(area({ scope: "ZIP", zip: "17013" }), { zip: "17015" }), "outside_area");
  assert.equal(code(area({ scope: "STATE", status: "INACTIVE" }), {}), "outside_area");
  assert.equal(code({ territories: [] }, {}), "outside_area");
  for (const bad of [{ line1: " " }, { city: "" }, { zip: "1701" }, { state: "Narnia" }, { extra: 1 }]) assert.equal(code(county, bad), "invalid", JSON.stringify(bad));
  assert.equal(addr.validateServiceAddress(county, null).ok, false);
});
