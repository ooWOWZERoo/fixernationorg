import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const AT = new Date("2027-01-15T00:00:00Z");
const FIELDS = ["takeRateBps", "fixedFeeCents", "minFeeCents", "maxFeeCents", "processingPaidBy", "commissionCapBps", "commissionFundedBy", "memberDiscountFundedBy", "returnWindowDays", "payoutDelayDays", "reserveBps", "reserveReleaseDays", "holdDaysNewSeller"];
const row = (scope, scopeRef, fields = {}) => ({ ...Object.fromEntries(FIELDS.map((f) => [f, null])), id: scope + "-" + (scopeRef ?? "all"), scope, scopeRef, version: 1, effectiveFrom: new Date("2027-01-01"), effectiveTo: null, note: "private note", ...fields });
const GLOBAL = row("GLOBAL", null, { takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM" });
const SCOPED = [row("CATEGORY", "c1", { takeRateBps: 1400, fixedFeeCents: 30 }), row("TIER", "TRUSTED", { takeRateBps: 1300 }), row("SELLER", "s1", { takeRateBps: 1200 }), row("PRODUCT", "l1", { takeRateBps: 1100 })];
const OTHERS = [row("CATEGORY", "c2", { takeRateBps: 1 }), row("TIER", "NEW", { takeRateBps: 2 }), row("SELLER", "s2", { takeRateBps: 3 }), row("PRODUCT", "l2", { takeRateBps: 4 })];

// Applies the same filter Postgres would.
const matches = (r, w) => {
  const inDates = r.effectiveFrom <= w.effectiveFrom.lte && (r.effectiveTo === null || r.effectiveTo > w.AND[0].OR[1].effectiveTo.gt);
  return inDates && w.AND[1].OR.some((o) => o.scope === r.scope && (o.scopeRef === undefined || o.scopeRef === r.scopeRef));
};
const lib = (table) => loadServer("src/lib/market/terms-store.ts", { "@/lib/db": { db: { commercialTerms: { findMany: async ({ where }) => table.filter((r) => matches(r, where)) } } } });
const { canonicalJson, hashTermsSnapshot } = loadServer("src/lib/market/terms-snapshot.ts", {});
const seller = { id: "s1", tier: "TRUSTED", agreementAcceptedVersion: 3 };
const listing = { id: "l1", sellerId: "s1", categoryId: "c1" };
const resolve = (table, over = {}) => lib(table).resolveLineTerms({ seller, listing, at: AT, ...over });

test("a sale uses all five scopes, narrowest last, and only the rows that apply to it", async () => {
  for (let n = 0; n <= SCOPED.length; n++) {
    const { snapshot } = await resolve([...OTHERS, ...SCOPED.slice(0, n), GLOBAL]);
    assert.equal(snapshot.terms.takeRateBps, 1500 - n * 100);
    assert.deepEqual(snapshot.sources.map((s) => s.id), [GLOBAL, ...SCOPED.slice(0, n)].map((r) => r.id));
  }
  const { snapshot } = await resolve([GLOBAL, ...SCOPED]);
  assert.equal(snapshot.terms.fixedFeeCents, 30); // inherited from the category
  assert.equal(snapshot.agreementVersion, 3);
  assert.ok(!JSON.stringify(snapshot).includes("private note"));
});

test("terms outside their dates are ignored", async () => {
  const table = [GLOBAL, row("PRODUCT", "l1", { takeRateBps: 900, effectiveTo: AT }), row("SELLER", "s1", { takeRateBps: 800, effectiveFrom: new Date("2027-02-01") })];
  assert.equal((await resolve(table)).snapshot.terms.takeRateBps, 1500);
  assert.equal((await resolve(table, { at: new Date("2027-01-14") })).snapshot.terms.takeRateBps, 900);
});

test("the hash survives key order and changes with the terms", async () => {
  const { snapshot, termsHash } = await resolve([GLOBAL, ...SCOPED]);
  assert.match(termsHash, /^[0-9a-f]{64}$/);
  const reversed = (v) => (Array.isArray(v) ? v.map(reversed) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)])) : v);
  assert.equal(hashTermsSnapshot(reversed(snapshot)), termsHash);
  assert.equal((await resolve([...SCOPED, GLOBAL])).termsHash, termsHash);
  assert.notEqual((await resolve([GLOBAL])).termsHash, termsHash);
  assert.notEqual((await resolve([GLOBAL, ...SCOPED], { seller: { ...seller, agreementAcceptedVersion: 4 } })).termsHash, termsHash);
  assert.equal(canonicalJson({ b: [1, null, "x"], a: { d: true, c: 2 } }), '{"a":{"c":2,"d":true},"b":[1,null,"x"]}');
  assert.throws(() => canonicalJson({ a: undefined }), TypeError);
  assert.throws(() => canonicalJson(NaN), TypeError);
});

test("seller-funded commission, missing terms and another seller's listing are refused", async () => {
  await assert.rejects(resolve([GLOBAL, row("PRODUCT", "l1", { commissionFundedBy: "SELLER" })]), (e) => e.code === "terms_unsupported");
  await assert.rejects(resolve(SCOPED), (e) => e.code === "terms_not_configured");
  await assert.rejects(resolve([GLOBAL], { listing: { ...listing, sellerId: "s2" } }), RangeError);
});
