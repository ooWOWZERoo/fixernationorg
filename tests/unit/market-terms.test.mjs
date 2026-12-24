import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const { resolveTerms, planSupersede, assertTermsInput, TERMS_FIELDS } = await loadTs("src/lib/market/terms.ts");

const d = (s) => new Date(s + "T00:00:00.000Z");
const NOW = d("2027-01-15");
const blank = Object.fromEntries(TERMS_FIELDS.map((f) => [f, null]));
const row = (scope, fields = {}) => ({
  ...blank, id: scope.toLowerCase() + "-" + (fields.version ?? 1), scope, scopeRef: scope === "GLOBAL" ? null : scope + "-ref",
  version: 1, effectiveFrom: d("2027-01-01"), effectiveTo: null, ...fields,
});
const global = (fields = {}) => row("GLOBAL", { takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM", ...fields });
const code = (c) => (err) => err.code === c;

test("the narrowest scope wins whatever order the rows arrive in", () => {
  const chain = [global(), row("CATEGORY", { takeRateBps: 1400 }), row("TIER", { takeRateBps: 1300 }), row("SELLER", { takeRateBps: 1200 }), row("PRODUCT", { takeRateBps: 1100 })];
  for (let n = chain.length; n > 0; n--) {
    const want = 1500 - (n - 1) * 100;
    assert.equal(resolveTerms({ scopeChain: chain.slice(0, n), at: NOW }).terms.takeRateBps, want);
    assert.equal(resolveTerms({ scopeChain: chain.slice(0, n).reverse(), at: NOW }).terms.takeRateBps, want);
  }
  assert.deepEqual(resolveTerms({ scopeChain: [...chain].reverse(), at: NOW }).sources.map((s) => s.id), ["global-1", "category-1", "tier-1", "seller-1", "product-1"]);
});

test("null inherits field by field, zero overrides, unset everywhere stays null", () => {
  const { terms, sources } = resolveTerms({
    scopeChain: [global({ fixedFeeCents: 30, minFeeCents: 50 }), row("TIER", { minFeeCents: 25 }), row("SELLER", { fixedFeeCents: 0, processingPaidBy: "PLATFORM", version: 4 })],
    at: NOW,
  });
  assert.equal(terms.takeRateBps, 1500);
  assert.equal(terms.fixedFeeCents, 0);
  assert.equal(terms.minFeeCents, 25);
  assert.equal(terms.processingPaidBy, "PLATFORM");
  assert.equal(terms.commissionFundedBy, "PLATFORM");
  assert.equal(terms.returnWindowDays, null);
  assert.deepEqual(Object.keys(terms).sort(), [...TERMS_FIELDS].sort());
  assert.deepEqual(sources, [{ id: "global-1", version: 1 }, { id: "tier-1", version: 1 }, { id: "seller-4", version: 4 }]);
});

test("start is inclusive, end is exclusive", () => {
  const v1 = global({ effectiveTo: d("2027-02-01") });
  const v2 = global({ version: 2, takeRateBps: 1000, effectiveFrom: d("2027-02-01") });
  const rate = (at) => resolveTerms({ scopeChain: [v2, v1], at }).terms.takeRateBps;
  assert.equal(rate(d("2027-01-01")), 1500);
  assert.equal(rate(new Date(d("2027-02-01").getTime() - 1)), 1500);
  assert.equal(rate(d("2027-02-01")), 1000);
  const ended = row("SELLER", { takeRateBps: 500, effectiveTo: d("2027-01-10") });
  assert.equal(resolveTerms({ scopeChain: [v1, ended], at: NOW }).terms.takeRateBps, 1500);
});

test("the highest version wins when two rows overlap", () => {
  const { terms, sources } = resolveTerms({ scopeChain: [global({ version: 3, takeRateBps: 900 }), global({ version: 2 })], at: NOW });
  assert.equal(terms.takeRateBps, 900);
  assert.deepEqual(sources, [{ id: "global-3", version: 3 }]);
});

test("no GLOBAL row in effect throws, never a default", () => {
  assert.throws(() => resolveTerms({ scopeChain: [], at: NOW }), code("terms_not_configured"));
  assert.throws(() => resolveTerms({ scopeChain: [row("SELLER", { takeRateBps: 100 })], at: NOW }), code("terms_not_configured"));
  assert.throws(() => resolveTerms({ scopeChain: [global({ effectiveFrom: d("2027-03-01") })], at: NOW }), code("terms_not_configured"));
});

test("a mixed-up chain or an invalid date is refused", () => {
  assert.throws(() => resolveTerms({ scopeChain: [global(), row("SELLER"), row("SELLER", { scopeRef: "someone-else" })], at: NOW }), RangeError);
  assert.throws(() => resolveTerms({ scopeChain: [global({ scopeRef: "x" })], at: NOW }), RangeError);
  assert.throws(() => resolveTerms({ scopeChain: [global(), row("TIER", { scopeRef: null })], at: NOW }), RangeError);
  assert.throws(() => resolveTerms({ scopeChain: [global()], at: new Date("nope") }), RangeError);
});

test("a new version closes the open row and cancels later scheduled ones", () => {
  const rows = [
    global({ effectiveFrom: d("2026-01-01"), effectiveTo: d("2026-06-01") }),
    global({ version: 2, effectiveFrom: d("2026-06-01"), effectiveTo: d("2027-03-01") }),
    global({ version: 3, effectiveFrom: d("2027-03-01") }),
    global({ version: 4, effectiveFrom: d("2027-04-01"), effectiveTo: d("2027-04-01") }),
  ];
  const plan = planSupersede(rows, NOW);
  assert.deepEqual(plan, [
    { id: "global-2", version: 2, effectiveTo: NOW },
    { id: "global-3", version: 3, effectiveTo: d("2027-03-01") },
  ]);
  const after = rows.map((r) => ({ ...r, ...plan.find((p) => p.id === r.id) }));
  after.push(global({ version: 5, takeRateBps: 700, effectiveFrom: NOW }));
  const versionAt = (at) => resolveTerms({ scopeChain: after, at }).sources[0].version;
  assert.equal(versionAt(new Date(NOW.getTime() - 1)), 2);
  assert.equal(versionAt(NOW), 5);
  assert.equal(versionAt(d("2027-05-01")), 5);
});

test("input rules", () => {
  const input = (over = {}) => ({ ...global({ effectiveFrom: NOW }), ...over });
  const refused = (over) => assert.throws(() => assertTermsInput(input(over), NOW), code("terms_invalid"));
  assert.doesNotThrow(() => assertTermsInput(input(), NOW));
  assert.doesNotThrow(() => assertTermsInput(input({ ...blank, scope: "SELLER", scopeRef: "s1", effectiveTo: d("2027-02-01") }), NOW));
  refused({ takeRateBps: null });
  refused({ scopeRef: "x" });
  refused({ effectiveTo: d("2027-02-01") });
  refused({ scope: "SELLER" });
  refused({ minFeeCents: 200, maxFeeCents: 100 });
  refused({ effectiveFrom: d("2027-01-14") });
  refused({ scope: "SELLER", scopeRef: "s1", effectiveTo: NOW });
});
