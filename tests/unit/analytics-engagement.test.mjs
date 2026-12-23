// Run: node --test tests/unit/analytics-engagement.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const E = await import("../../src/lib/analytics/engagement.ts");

test("engagement reads who and when only, never what a person wrote or felt", () => {
  const allowed = new Set(E.ALLOWED_COLUMNS);
  for (const s of E.ACTION_SOURCES) {
    for (const c of s.columns) assert.ok(allowed.has(c), `${s.key} reads ${c}, which is not on the allowed list`);
    const sql = [s.from, s.user, s.at, s.where ?? ""].join(" ");
    for (const bad of E.FORBIDDEN_COLUMNS) assert.equal(new RegExp(`"${bad}"`, "i").test(sql), false, `${s.key} must not touch "${bad}"`);
    // Every quoted column in the source text is declared in `columns`.
    const used = [...sql.matchAll(/\.\s*"([A-Za-z]+)"/g)].map((m) => m[1]);
    for (const u of used) assert.ok(s.columns.includes(u), `${s.key} uses ${u} without declaring it`);
  }
});

test("the daily check-in source reads only the person and the time", () => {
  const c = E.ACTION_SOURCES.find((s) => s.key === "checkin");
  assert.deepEqual([...c.columns].sort(), ["createdAt", "userId"]);
});

test("every counted action in the approved definition has a source, and nothing else does", () => {
  assert.deepEqual([...new Set(E.ACTION_SOURCES.map((s) => s.group))].sort(), ["checkin", "community", "event", "favorite", "plan", "progress"]);
  assert.deepEqual(Object.keys(E.GROUP_LABELS).sort(), ["checkin", "community", "event", "favorite", "plan", "progress"]);
  assert.equal(new Set(E.ACTION_SOURCES.map((s) => s.key)).size, E.ACTION_SOURCES.length);
});

test("who is eligible at a moment", () => {
  const at = new Date("2027-03-21T04:00:00Z");
  const d = (s) => new Date(s);
  const m = (status, created, end = null) => ({ status, createdAt: d(created), currentPeriodEnd: end ? d(end) : null });
  assert.equal(E.isEligibleAt(m("ACTIVE", "2027-01-01T00:00:00Z"), at), true);
  assert.equal(E.isEligibleAt(m("TRIALING", "2027-03-02T00:00:00Z"), at), true);
  assert.equal(E.isEligibleAt(m("ACTIVE", "2027-03-25T00:00:00Z"), at), false, "not started yet");
  assert.equal(E.isEligibleAt(m("CANCELED", "2027-01-01T00:00:00Z", "2027-04-05T00:00:00Z"), at), true, "paid through the end");
  assert.equal(E.isEligibleAt(m("CANCELED", "2027-01-01T00:00:00Z", "2027-03-10T00:00:00Z"), at), false, "ended before");
  assert.equal(E.isEligibleAt(m("CANCELED", "2027-01-01T00:00:00Z", null), at), false);
  assert.equal(E.isEligibleAt(m("INCOMPLETE", "2027-01-01T00:00:00Z"), at), false);
  assert.equal(E.isEligibleAt(m("PAST_DUE", "2027-01-01T00:00:00Z"), at), false);
});

test("week buckets cover the period exactly, counted from its first day", () => {
  const w = E.weekBuckets({ from: "2027-03-01", to: "2027-03-20" });
  assert.deepEqual(w, [{ from: "2027-03-01", to: "2027-03-07" }, { from: "2027-03-08", to: "2027-03-14" }, { from: "2027-03-15", to: "2027-03-20" }]);
  assert.deepEqual(E.weekBuckets({ from: "2027-03-05", to: "2027-03-05" }), [{ from: "2027-03-05", to: "2027-03-05" }]);
  assert.equal(E.weekBuckets({ from: "2027-01-01", to: "2027-12-31" }).length, 53);
});

test("cohort months end with the month of the anchor, across a year boundary", () => {
  assert.deepEqual(E.monthStarts("2027-03-20", 6), ["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01"]);
  assert.deepEqual(E.monthStarts("2027-01-31", 3), ["2026-11-01", "2026-12-01", "2027-01-01"]);
});

test("the rate is unavailable, not zero, when nobody was eligible", () => {
  const none = E.totalsFrom({ eligible: 0, engaged: 0 });
  assert.equal(none.rate.state, "unavailable");
  assert.equal(none.eligible.state, "zero");
  const some = E.totalsFrom({ eligible: 8, engaged: 6 });
  assert.equal(some.rate.value, 0.75);
  assert.equal(some.notEngaged.value, 2);
  assert.equal(E.totalsFrom({ eligible: 5, engaged: 0 }).rate.state, "zero", "a real 0% when members existed");
});
