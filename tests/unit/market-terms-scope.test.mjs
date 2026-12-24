import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const { assertTermsTarget } = await loadTs("src/lib/market/terms-scope.ts");

function lookup() {
  const asked = [];
  const has = (kind, id) => async (ref) => { asked.push(kind + ":" + ref); return ref === id; };
  return { asked, category: has("category", "cat1"), seller: has("seller", "sel1"), listing: has("listing", "lst1") };
}
const refused = (scope, ref, code, status) =>
  assert.rejects(assertTermsTarget(scope, ref, lookup()), (e) => e.name === "MarketRuleError" && e.code === code && e.status === status);

test("category, seller and product terms must point at a real row of that kind", async () => {
  for (const [scope, ref, kind] of [["CATEGORY", "cat1", "category"], ["SELLER", "sel1", "seller"], ["PRODUCT", "lst1", "listing"]]) {
    const db = lookup();
    await assertTermsTarget(scope, ref, db);
    assert.deepEqual(db.asked, [kind + ":" + ref]);
  }
  await refused("CATEGORY", "lst1", "category_not_found", 404);
  await refused("SELLER", "cat1", "seller_not_found", 404);
  await refused("PRODUCT", "cat1", "listing_not_found", 404);
});

test("a missing reference is refused before any lookup", async () => {
  for (const scope of ["CATEGORY", "SELLER", "PRODUCT", "TIER"]) {
    for (const ref of [null, ""]) await refused(scope, ref, "terms_invalid", 400);
  }
});

test("tiers are checked by name, global needs no lookup", async () => {
  const db = lookup();
  await assertTermsTarget("TIER", "TOP", db);
  await assertTermsTarget("GLOBAL", null, db);
  assert.deepEqual(db.asked, []);
  await refused("TIER", "GOLD", "terms_invalid", 400);
});
