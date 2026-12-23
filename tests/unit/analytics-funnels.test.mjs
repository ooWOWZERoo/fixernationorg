// Run: node --test tests/unit/analytics-funnels.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const F = await import("../../src/lib/analytics/funnels.ts");
const Q = await import("../../src/lib/analytics/funnel-queries.ts");
const O = await import("../../src/lib/analytics/outcomes.ts");
const C = await import("../../src/lib/analytics/campaign-reports.ts");
const E = await import("../../src/lib/analytics/events.ts");

test("every funnel starts with a visit, uses real event names, and only the server writes outcomes", () => {
  for (const f of F.ALL_FUNNELS) {
    assert.ok(f.steps.length >= 2, `${f.key} has at least two steps`);
    assert.equal(new Set(f.steps.map((s) => s.key)).size, f.steps.length, `${f.key} step keys are unique`);
    assert.equal(f.steps[0].match.kind, "visit");
    for (const s of f.steps.slice(1)) {
      if (f.unit === "visitors") assert.notEqual(s.match.kind, "visit", `${f.key}/${s.key}`);
      if (s.match.kind === "event") {
        assert.ok(s.match.name in E.EVENTS, `${s.match.name} is in the registry`);
        assert.equal(E.EVENTS[s.match.name].source, "server", `${s.match.name} is written by the server`);
      }
      if (s.match.kind === "page") assert.ok(s.match.paths.every((p) => p.startsWith("/")));
    }
  }
  assert.equal(F.VISITOR_FUNNELS.length, 6);
  assert.equal(new Set(F.ALL_FUNNELS.map((f) => f.key)).size, 7, "seven funnels");
});

test("a browser can never send an outcome", () => {
  for (const name of F.eventNamesUsed(F.VISITOR_FUNNELS)) assert.equal(E.isClientEvent(name), false, name);
  assert.equal(E.isClientEvent("checkout_started"), false);
  assert.equal(E.isClientEvent("purchase_completed"), false);
  assert.ok(E.SERVER_EVENT_NAMES.includes("purchase_completed"));
  assert.ok(!E.SERVER_EVENT_NAMES.includes("page_view"));
});

test("purchase events keep only the amount and currency", () => {
  assert.deepEqual(E.cleanProps("purchase_completed", { amountCents: 4900.4, currency: "usd", email: "x@y.z", card: "4242" }), { amountCents: 4900, currency: "usd" });
});

test("a funnel never grows going down", () => {
  assert.deepEqual(F.enforceFunnelShape([10, 12, 5, 7]), [10, 10, 5, 5]);
  assert.deepEqual(F.enforceFunnelShape([10, null, 5]), [10, null, 5], "a missing step stays missing");
  assert.deepEqual(F.enforceFunnelShape([]), []);
});

test("rates, drop-off and the unavailable state", () => {
  const def = (key) => ({ key, label: key, description: "", match: { kind: "visit" } });
  const steps = F.buildSteps([
    { def: def("a"), count: 200, previous: 100, sourceTotal: null, trackedTotal: null, note: null },
    { def: def("b"), count: 50, previous: 40, sourceTotal: null, trackedTotal: null, note: null },
    { def: def("c"), count: 0, previous: 0, sourceTotal: 9, trackedTotal: 0, note: null },
    { def: def("d"), count: null, previous: null, sourceTotal: null, trackedTotal: null, note: "why" },
  ], true);
  assert.equal(steps[0].rateFromPrevious, null);
  assert.equal(steps[1].rateFromPrevious, 0.25);
  assert.equal(steps[1].lost, 150);
  assert.equal(steps[2].count.state, "zero", "zero is a real zero");
  assert.equal(steps[2].rateFromPrevious, 0);
  assert.equal(steps[3].count.state, "unavailable");
  assert.equal(steps[3].rateFromPrevious, null, "no rate from a missing count");
  assert.equal(steps[1].previous.value, 40);
  assert.equal(F.overallRate(steps), null, "the last step is unavailable, so there is no overall rate");
  assert.equal(F.overallRate(steps.slice(0, 2)), 0.25);
  assert.equal(F.share(5, 0), null);
  assert.equal(F.share(null, 5), null);
});

test("small samples are flagged", () => {
  const mk = (n) => [{ count: { value: n } }];
  assert.equal(F.isLowSample(mk(29)), true);
  assert.equal(F.isLowSample(mk(30)), false);
  assert.equal(F.isLowSample(mk(null)), false);
  assert.equal(F.linkedShare(4, 6), 4 / 6);
  assert.equal(F.linkedShare(9, 6), 1, "never more than all of them");
  assert.equal(F.linkedShare(1, 0), null);
});

const cov = { startDay: "2027-03-12", sessionFloor: "2026-02-01", eventFloor: "2026-12-20" };
const live = { availability: "full", source: "live", note: null };
const funnel = F.VISITOR_FUNNELS[0];

test("steps are measurable only where the data exists", () => {
  const r = (from, to) => ({ from, to });
  const ok = Q.stepAvailability(funnel, r("2027-03-13", "2027-03-20"), live, cov, { startDay: "2027-03-12" });
  assert.equal(ok.measurable, 4);
  const noOutcomes = Q.stepAvailability(funnel, r("2027-03-13", "2027-03-20"), live, cov, { startDay: null });
  assert.equal(noOutcomes.measurable, 2, "visit and the sign-up page can be shown, outcomes cannot");
  assert.match(noOutcomes.notes[2], /not started/);
  const before = Q.stepAvailability(funnel, r("2027-03-01", "2027-03-05"), live, cov, { startDay: "2027-03-12" });
  assert.equal(before.measurable, 2);
  assert.match(before.notes[2], /since 2027-03-12/);
  const partial = Q.stepAvailability(funnel, r("2027-03-01", "2027-03-20"), live, cov, { startDay: "2027-03-12" });
  assert.equal(partial.measurable, 4);
  assert.match(partial.notes[2], /Earlier days/);
  const old = Q.stepAvailability(funnel, r("2026-06-01", "2026-06-30"), live, cov, { startDay: "2027-03-12" });
  assert.equal(old.measurable, 1);
  assert.match(old.notes[1], /limited time/);
  const none = Q.stepAvailability(funnel, r("2027-03-13", "2027-03-20"), { availability: "none", source: "none", note: "No visits." }, cov, { startDay: "2027-03-12" });
  assert.equal(none.measurable, 0);
  assert.equal(none.notes[0], "No visits.");
});

test("consent is read from the request the way the collector reads it", () => {
  const h = (o) => ({ headers: o });
  assert.equal(O.requestConsent(undefined), "none");
  assert.equal(O.requestConsent(h({})), "none", "a webhook has no cookies");
  assert.equal(O.requestConsent(h({ cookie: "fn_consent=a1; fn_vid=x" })), "granted");
  assert.equal(O.requestConsent(h({ cookie: "fn_consent=a0" })), "declined");
  assert.equal(O.requestConsent(h({ cookie: "theme=dark" })), "declined", "cookies but no consent cookie means not allowed");
  assert.equal(O.requestConsent(h({ cookie: "fn_consent=a1", "sec-gpc": "1" })), "declined", "Global Privacy Control wins");
});

test("outcome ids are built from the record, and stay a sensible length", () => {
  assert.equal(O.outcomeEventId("membership_activated", "user_1"), "srv:membership_activated:user_1");
  assert.equal(O.outcomeEventId("x", "y".repeat(500)).length, 200);
});

test("campaign tags, rates and outcome availability", () => {
  assert.equal(C.campaignTag("Spring Sale 2027!"), "spring-sale-2027");
  assert.equal(C.campaignTag("  --Hello__World--  "), "hello-world");
  assert.equal(C.campaignTag("!!!"), "");
  assert.equal(C.ratePer100(1, 3), 33.3);
  assert.equal(C.ratePer100(0, 10), 0);
  assert.equal(C.ratePer100(5, 0), null);
  assert.equal(C.ratePer100(null, 10), null);
  assert.equal(C.outcomeAvailability({ from: "2027-03-01", to: "2027-03-31" }, { startDay: null }).available, false);
  assert.equal(C.outcomeAvailability({ from: "2027-03-01", to: "2027-03-05" }, { startDay: "2027-03-12" }).available, false);
  const part = C.outcomeAvailability({ from: "2027-03-01", to: "2027-03-31" }, { startDay: "2027-03-12" });
  assert.equal(part.available, true);
  assert.match(part.note, /2027-03-12/);
  const full = C.outcomeAvailability({ from: "2027-03-12", to: "2027-03-31" }, { startDay: "2027-03-12" });
  assert.deepEqual(full, { available: true, note: null });
});
