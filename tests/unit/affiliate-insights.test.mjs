// Run: node --test tests/unit/affiliate-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { affiliateInsights } from "../../src/lib/affiliate-insights.ts";

const base = () => ({ promoCodes: [{ usedCount: 2, maxUses: null }], activeTerritories: 1, pendingRequests: 0 });

test("nothing to say shows nothing", () => {
  assert.deepEqual(affiliateInsights(base()), []);
});

test("unused code: needs at least one code and zero uses on every code", () => {
  const i = base();
  i.promoCodes = [];
  assert.equal(affiliateInsights(i).length, 0);
  i.promoCodes = [{ usedCount: 0, maxUses: null }];
  assert.equal(affiliateInsights(i)[0].id, "code-unused");
  i.promoCodes = [{ usedCount: 0, maxUses: null }, { usedCount: 1, maxUses: null }];
  assert.equal(affiliateInsights(i).length, 0);
});

test("a code at its limit is flagged without naming the code", () => {
  const i = base();
  i.promoCodes = [{ usedCount: 5, maxUses: 5 }];
  const [a] = affiliateInsights(i);
  assert.equal(a.id, "code-full");
  assert.equal(a.text, "One of your codes has used all 5 of its uses.");
  i.promoCodes = [{ usedCount: 4, maxUses: 5 }];
  assert.equal(affiliateInsights(i).length, 0);
  i.promoCodes = [{ usedCount: 5, maxUses: 5 }, { usedCount: 9, maxUses: 9 }];
  assert.match(affiliateInsights(i)[0].text, /^2 of your codes/);
});

test("no territory only when none is active and none is pending", () => {
  const i = base();
  i.activeTerritories = 0;
  assert.equal(affiliateInsights(i)[0].id, "no-territory");
  i.pendingRequests = 1;
  assert.equal(affiliateInsights(i).length, 0);
});

test("order: full, unused, no-territory", () => {
  const i = { promoCodes: [{ usedCount: 0, maxUses: 0 }, { usedCount: 3, maxUses: 3 }], activeTerritories: 0, pendingRequests: 0 };
  // second code is full; first has maxUses 0 (treated as unlimited), so not every code is unused
  assert.deepEqual(affiliateInsights(i).map((x) => x.id), ["code-full", "no-territory"]);
});
