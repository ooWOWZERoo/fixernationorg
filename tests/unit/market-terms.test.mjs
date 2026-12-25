import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const { resolveTerms, planSupersede, assertTermsInput, assertInheritedFeeRange, TERMS_FIELDS } = await loadTs("src/lib/market/terms.ts");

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
  const plan = planSupersede(rows, NOW, null);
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

// Applies the plan the way createTermsVersion does: close what it says, then add the row.
function save(rows, next) {
  const plan = planSupersede(rows, next.effectiveFrom, next.effectiveTo);
  return [...rows.map((r) => ({ ...r, ...plan.find((p) => p.id === r.id) })), next];
}
const seller = (version, bps, from, to = null) => row("SELLER", { version, takeRateBps: bps, effectiveFrom: d(from), effectiveTo: to && d(to) });
const rateOn = (rows, day) => resolveTerms({ scopeChain: [global(), ...rows], at: typeof day === "string" ? d(day) : day }).terms.takeRateBps;

test("a promotional rate ends and the seller's standing rate comes back, not the global one", () => {
  const rows = save([seller(1, 1200, "2027-01-02")], seller(2, 1000, "2027-01-15", "2027-01-31"));
  assert.equal(rows[0].effectiveTo, null);
  assert.equal(rateOn(rows, "2027-01-14"), 1200);
  assert.equal(rateOn(rows, "2027-01-15"), 1000);
  assert.equal(rateOn(rows, new Date(d("2027-01-31").getTime() - 1)), 1000);
  assert.equal(rateOn(rows, "2027-01-31"), 1200);
  assert.equal(rateOn(rows, "2028-01-01"), 1200);
});

test("a promotion with nothing underneath goes back to the wider terms", () => {
  const rows = save([], seller(1, 1000, "2027-01-15", "2027-01-31"));
  assert.equal(rateOn(rows, "2027-01-20"), 1000);
  assert.equal(rateOn(rows, "2027-01-31"), 1500);
});

test("a promotion leaves a scheduled standing rate alone, even when they overlap", () => {
  let rows = save([seller(1, 1200, "2027-01-02")], seller(2, 1100, "2027-03-01"));
  rows = save(rows, seller(3, 1000, "2027-02-15", "2027-03-15"));
  assert.deepEqual(["2027-02-14", "2027-02-20", "2027-03-05", "2027-03-15"].map((day) => rateOn(rows, day)), [1200, 1000, 1000, 1100]);
});

test("a new standing rate ends a running promotion and cancels a scheduled one", () => {
  let rows = save([seller(1, 1200, "2027-01-02")], seller(2, 1000, "2027-01-15", "2027-01-31"));
  rows = save(rows, seller(3, 900, "2027-02-10", "2027-02-20"));
  rows = save(rows, seller(4, 1300, "2027-01-20"));
  assert.deepEqual(["2027-01-19", "2027-01-20", "2027-02-15", "2027-03-01"].map((day) => rateOn(rows, day)), [1000, 1300, 1300, 1300]);
});

test("a temporary rate that a promotion covers still ends on its own date", () => {
  let rows = save([], seller(1, 1200, "2027-01-02", "2027-02-10"));
  rows = save(rows, seller(2, 1000, "2027-01-15", "2027-01-31"));
  assert.deepEqual(["2027-01-20", "2027-02-01", "2027-02-10"].map((day) => rateOn(rows, day)), [1000, 1200, 1500]);
});

test("a fee range is checked together with the end it inherits", () => {
  const wider = [global({ maxFeeCents: 300 }), row("TIER", { minFeeCents: 100 })];
  const check = (fields, rows = wider) => () => assertInheritedFeeRange(row("SELLER", { effectiveFrom: NOW, ...fields }), rows);
  assert.throws(check({ minFeeCents: 500 }), code("terms_invalid"));
  assert.throws(check({ maxFeeCents: 50 }), code("terms_invalid"));
  assert.doesNotThrow(check({ minFeeCents: 300 }));
  assert.doesNotThrow(check({ minFeeCents: 500, maxFeeCents: 900 }));
  assert.doesNotThrow(check({}));
  assert.doesNotThrow(check({ minFeeCents: 500 }, []));
  assert.doesNotThrow(check({ minFeeCents: 500 }, [global({ maxFeeCents: 300 }), row("TIER", { maxFeeCents: 1000 })]));
});

test("seller-funded commission is refused in every scope", () => {
  for (const base of [global({ effectiveFrom: NOW }), row("SELLER", { effectiveFrom: NOW })]) {
    assert.throws(() => assertTermsInput({ ...base, commissionFundedBy: "SELLER" }, NOW), (e) => e.status === 400 && e.message === "Seller-funded commission isn't available yet.");
  }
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
