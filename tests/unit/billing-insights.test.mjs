// Run: node --test tests/unit/billing-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { billingHero, billingNotes, daysUntil } from "../../src/lib/billing-insights.ts";

const NOW = "2026-12-20T12:00:00.000Z";
const fmt = (iso) => iso.slice(0, 10);
const base = () => ({
  status: "ACTIVE",
  currentPeriodEnd: "2027-01-19T12:00:00.000Z",
  trialEnd: null,
  cancelAtPeriodEnd: false,
  amount: 1999,
  interval: "MONTHLY",
  now: NOW,
});

test("daysUntil rounds a partial day up and never goes negative", () => {
  assert.equal(daysUntil("2026-12-20T12:00:01.000Z", NOW), 1);
  assert.equal(daysUntil("2026-12-21T12:00:00.000Z", NOW), 1);
  assert.equal(daysUntil("2026-12-20T12:00:00.000Z", NOW), 0);
  assert.equal(daysUntil("2026-12-01T12:00:00.000Z", NOW), 0);
});

test("active membership counts days to the renewal date and names the price", () => {
  const h = billingHero(base(), fmt);
  assert.equal(h.eyebrow, "Next renewal in");
  assert.equal(h.value, 30);
  assert.equal(h.line, "Renews 2027-01-19 for $19.99 / month.");
});

test("annual price says year", () => {
  const h = billingHero({ ...base(), interval: "ANNUAL", amount: 19900 }, fmt);
  assert.match(h.line, /\$199\.00 \/ year/);
});

test("trial counts to the trial end, not the renewal", () => {
  const h = billingHero({ ...base(), status: "TRIALING", trialEnd: "2026-12-27T12:00:00.000Z" }, fmt);
  assert.equal(h.eyebrow, "Free trial ends in");
  assert.equal(h.value, 7);
  assert.match(h.line, /won't be charged until then/);
});

test("a trial with no end date falls back to the plain membership hero", () => {
  const h = billingHero({ ...base(), status: "TRIALING", trialEnd: null, currentPeriodEnd: null }, fmt);
  assert.equal(h.value, null);
});

test("cancel-at-period-end wins over a normal renewal line", () => {
  const h = billingHero({ ...base(), cancelAtPeriodEnd: true }, fmt);
  assert.equal(h.eyebrow, "Membership ends in");
  assert.match(h.line, /reactivate any time before then/);
});

test("statuses with no date to count to show no number", () => {
  for (const status of ["PAST_DUE", "CANCELED", "INCOMPLETE"]) {
    assert.equal(billingHero({ ...base(), status }, fmt).value, null, status);
  }
});

test("a healthy membership shows no notes", () => {
  assert.deepEqual(billingNotes(base()), []);
  assert.deepEqual(billingNotes({ ...base(), status: "TRIALING", trialEnd: "2026-12-27T12:00:00.000Z" }), []);
  assert.deepEqual(billingNotes({ ...base(), cancelAtPeriodEnd: true }), []);
});

test("past due is the one note that needs action and opens the portal", () => {
  const n = billingNotes({ ...base(), status: "PAST_DUE" });
  assert.equal(n.length, 1);
  assert.equal(n[0].tone, "action");
  assert.equal(n[0].action, "portal");
});

test("canceled and incomplete point to the join page", () => {
  for (const status of ["CANCELED", "INCOMPLETE"]) {
    const n = billingNotes({ ...base(), status });
    assert.equal(n.length, 1, status);
    assert.equal(n[0].tone, "watch");
    assert.equal(n[0].action, "/join");
  }
});
