// Run: node --test tests/unit/admin-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardInsights, MAX_INSIGHTS } from "../../src/lib/admin-insights.ts";

const base = () => ({
  funnel: { needsReview: 0, paymentPending: 0, territoryPending: 0 },
  conversion: { avgDaysToReview: null },
  activation: { activeProviders: 0, providersWithAffiliate: 0 },
});

test("shows nothing when there is nothing to say", () => {
  assert.deepEqual(dashboardInsights(base()), []);
});

test("needs-review is an action, singular and plural wording", () => {
  const one = base();
  one.funnel.needsReview = 1;
  const [a] = dashboardInsights(one);
  assert.equal(a.tone, "action");
  assert.match(a.text, /^1 application is waiting/);
  const many = base();
  many.funnel.needsReview = 4;
  assert.match(dashboardInsights(many)[0].text, /^4 applications are waiting/);
});

test("average review time is mentioned only when known", () => {
  const i = base();
  i.funnel.needsReview = 2;
  assert.doesNotMatch(dashboardInsights(i)[0].text, /averaged/);
  i.conversion.avgDaysToReview = 3.5;
  assert.match(dashboardInsights(i)[0].text, /averaged 3\.5 days/);
});

test("zero is the boundary: no insight at 0, one at 1", () => {
  const i = base();
  assert.equal(dashboardInsights(i).length, 0);
  i.funnel.paymentPending = 1;
  assert.equal(dashboardInsights(i).length, 1);
});

test("provider affiliate gap needs real providers and a real gap", () => {
  const i = base();
  i.activation = { activeProviders: 0, providersWithAffiliate: 0 };
  assert.equal(dashboardInsights(i).length, 0);
  i.activation = { activeProviders: 5, providersWithAffiliate: 5 };
  assert.equal(dashboardInsights(i).length, 0);
  i.activation = { activeProviders: 5, providersWithAffiliate: 3 };
  assert.match(dashboardInsights(i)[0].text, /^2 of 5 active service providers have no affiliate yet/);
  i.activation = { activeProviders: 5, providersWithAffiliate: 4 };
  assert.match(dashboardInsights(i)[0].text, /has no affiliate yet/);
});

test("action comes first and the list is capped", () => {
  const i = base();
  i.funnel = { needsReview: 2, paymentPending: 3, territoryPending: 1 };
  i.activation = { activeProviders: 4, providersWithAffiliate: 1 };
  const out = dashboardInsights(i);
  assert.equal(out.length, MAX_INSIGHTS);
  assert.equal(out[0].id, "needs-review");
});
