// Run: node --test tests/unit/plan-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { planCounts, planAgeDays, planNotes } from "../../src/lib/plan-insights.ts";

const items = (...statuses) => statuses.map((status) => ({ status }));

test("counts split by status", () => {
  assert.deepEqual(planCounts(items("PENDING", "PENDING", "COMPLETED", "SKIPPED")), {
    total: 4,
    open: 2,
    done: 1,
    skipped: 1,
  });
  assert.deepEqual(planCounts([]), { total: 0, open: 0, done: 0, skipped: 0 });
});

test("age counts whole days and never goes negative", () => {
  const now = "2026-12-20T12:00:00.000Z";
  assert.equal(planAgeDays("2026-12-20T11:00:00.000Z", now), 0);
  assert.equal(planAgeDays("2026-12-19T11:00:00.000Z", now), 1);
  assert.equal(planAgeDays("2026-12-10T12:00:00.000Z", now), 10);
  assert.equal(planAgeDays("2027-01-01T00:00:00.000Z", now), 0);
});

test("an empty plan shows no notes", () => {
  assert.deepEqual(planNotes(planCounts([]), 30), []);
});

test("a plan under a day old with open items shows no age note", () => {
  assert.deepEqual(planNotes(planCounts(items("PENDING")), 0), []);
});

test("an older plan with open items says how old and how many are open", () => {
  const n = planNotes(planCounts(items("PENDING", "PENDING", "COMPLETED")), 1);
  assert.equal(n.length, 1);
  assert.equal(n[0].text, "This plan is 1 day old. 2 items are still open.");
  assert.equal(planNotes(planCounts(items("PENDING")), 5)[0].text, "This plan is 5 days old. 1 item is still open.");
});

test("when nothing is open it says everything is handled, whatever the age", () => {
  const n = planNotes(planCounts(items("COMPLETED", "COMPLETED")), 0);
  assert.equal(n.length, 1);
  assert.match(n[0].text, /^All 2 items in this plan are done or skipped/);
  assert.match(planNotes(planCounts(items("SKIPPED")), 9)[0].text, /^All 1 item in this plan is done or skipped/);
});

test("skipped items add a note that points at the Done list", () => {
  const n = planNotes(planCounts(items("PENDING", "SKIPPED", "SKIPPED")), 0);
  assert.equal(n.length, 1);
  assert.equal(n[0].id, "skipped");
  assert.match(n[0].text, /skipped 2 items/);
  assert.equal(n[0].href, "#done-list");
});

test("never more than the maximum notes", () => {
  const n = planNotes(planCounts(items("PENDING", "SKIPPED")), 4);
  assert.ok(n.length <= 3);
});
