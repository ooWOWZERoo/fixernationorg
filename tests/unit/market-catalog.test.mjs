import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const rules = await loadTs("src/lib/market/listing-rules.ts");
const { listingSchema } = await loadTs("src/lib/market/listing-input.ts");
const { slugFromTitle, firstFreeSlug, slugSearchPrefix } = await loadTs("src/lib/market/slug.ts");
const { slugProblem } = await loadTs("src/lib/market/seller-rules.ts");
const { serviceAreaMatches } = await loadTs("src/lib/market/service-area.ts");
const { listingSearchWhere, listingSearchPage, escapeLike } = await loadTs("src/lib/market/listing-search-core.ts");

const STATUSES = ["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "UNPUBLISHED"];

test("only the listed actions move a listing", () => {
  const moves = STATUSES.flatMap((s) => ["submit", "approve", "reject", "unpublish", "republish"].flatMap((a) => {
    // Each action is allowed for at least one kind of person; together they give exactly the five moves.
    const to = ["SELLER", "ADMIN"].map((by) => rules.nextListingStatus(s, a, { by, unpublishedBy: null })).find(Boolean);
    return to ? [s + ">" + to] : [];
  }));
  assert.deepEqual(moves, ["DRAFT>PENDING_REVIEW", "PENDING_REVIEW>APPROVED", "PENDING_REVIEW>REJECTED", "APPROVED>UNPUBLISHED", "UNPUBLISHED>APPROVED"]);
});

test("edits send a listing back for review only when they are material", () => {
  const after = (s, m) => rules.statusAfterEdit(s, m, null);
  assert.deepEqual(STATUSES.map((s) => after(s, ["title"])), ["DRAFT", null, "PENDING_REVIEW", "DRAFT", "DRAFT"]);
  assert.deepEqual(STATUSES.map((s) => after(s, [])), ["DRAFT", null, "APPROVED", "DRAFT", "UNPUBLISHED"]);
});

test("unpublish, rewrite, republish cannot skip review", () => {
  const seller = { by: "SELLER", unpublishedBy: "SELLER" };
  const down = rules.nextListingStatus("APPROVED", "unpublish", seller);
  assert.equal(rules.nextListingStatus(rules.statusAfterEdit(down, ["price"], "SELLER"), "republish", seller), null);
});

test("material changes: title, price, description, media and type", () => {
  const base = {
    type: "GOODS_PHYSICAL", title: "Candle", description: "Wax", priceCents: 1000,
    variants: [{ id: "v1", priceCents: null }, { id: "v2", priceCents: 1200 }],
    media: [{ kind: "IMAGE", url: "https://a/1" }, { kind: "IMAGE", url: "https://a/2" }],
  };
  const diff = (over) => rules.changedMaterialFields(base, { ...base, ...over });
  assert.deepEqual(diff({}), []);
  assert.deepEqual(diff({ title: "Candles" }), ["title"]);
  assert.deepEqual(diff({ description: "Soy" }), ["description"]);
  assert.deepEqual(diff({ type: "SERVICE" }), ["type"]);
  assert.deepEqual(diff({ priceCents: 999 }), ["price"]);
  assert.deepEqual(diff({ variants: [base.variants[0], { id: "v2", priceCents: 1300 }] }), ["price"]);
  assert.deepEqual(diff({ variants: [...base.variants, { priceCents: 5000 }] }), ["price"]);
  assert.deepEqual(diff({ variants: [...base.variants, { priceCents: null }] }), []);
  assert.deepEqual(diff({ media: [...base.media].reverse() }), []);
  assert.deepEqual(diff({ media: [base.media[0]] }), ["media"]);
  assert.deepEqual(diff({ media: [base.media[0], { kind: "VIDEO", url: "https://a/2" }] }), ["media"]);
});

test("stock: null for services and digital goods, never below what is reserved", () => {
  assert.equal(rules.stockProblem("GOODS_PHYSICAL", null, 5), null);
  assert.equal(rules.stockProblem("GOODS_PHYSICAL", 5, 5), null);
  assert.equal(rules.stockProblem("GOODS_PHYSICAL", 0), null);
  assert.match(rules.stockProblem("GOODS_PHYSICAL", 4, 5), /already reserved \(5\)/);
  assert.notEqual(rules.stockProblem("GOODS_PHYSICAL", -1), null);
  assert.notEqual(rules.stockProblem("GOODS_PHYSICAL", 1.5), null);
  assert.notEqual(rules.stockProblem("GOODS_PHYSICAL", null, -1), null);
  for (const type of ["GOODS_DIGITAL", "SERVICE"]) {
    assert.equal(rules.stockProblem(type, null), null);
    assert.notEqual(rules.stockProblem(type, 0), null);
  }
  assert.equal(rules.availableQty({ stockQty: null, reservedQty: 3 }), null);
  assert.equal(rules.availableQty({ stockQty: 5, reservedQty: 3 }), 2);
});

test("goods get a Default variant, services don't need one", () => {
  assert.equal(rules.withDefaultVariant("GOODS_PHYSICAL", [])[0].label, "Default");
  assert.equal(rules.withDefaultVariant("GOODS_DIGITAL", []).length, 1);
  assert.deepEqual(rules.withDefaultVariant("SERVICE", []), []);
  const own = [{ label: "Large", sku: null, priceCents: null, stockQty: 2, active: true }];
  assert.equal(rules.withDefaultVariant("GOODS_PHYSICAL", own), own);
});

const listing = (over = {}) => ({ type: "GOODS_PHYSICAL", title: "Candle", description: "Wax", categoryId: "c1", priceCents: 1800, ...over });
const ok = (over, preview = false) => listingSchema({ preview }).safeParse(listing(over)).success;

test("validation: price limits and title length", () => {
  assert.deepEqual([99, 100, 1_000_000, 1_000_001, 100.5].map((priceCents) => ok({ priceCents })), [false, true, true, false, false]);
  assert.deepEqual([99, 100, 1_000_001, null].map((priceCents) => ok({ variants: [{ label: "A", priceCents }] })), [false, true, false, true]);
  assert.equal(ok({ title: "a".repeat(120) }), true);
  assert.equal(ok({ title: "a".repeat(121) }), false);
  assert.equal(ok({ title: "   " }), false);
});

test("validation: media must be https and from the host the site can show, in Preview or not", () => {
  const media = (url) => ({ media: [{ kind: "IMAGE", url }] });
  const cloud = "https://res.cloudinary.com/demo/image/upload/a.jpg";
  for (const preview of [true, false]) {
    assert.equal(ok(media(cloud), preview), true);
    for (const bad of ["https://example.com/a.jpg", "https://res.cloudinary.com.evil.test/a.jpg", "https://evil.test/res.cloudinary.com/a.jpg", "https://res.cloudinary.com:8443/a.jpg", cloud.replace("https", "http"), "javascript:alert(1)", "data:image/png;base64,AA", "/a.jpg", "https://u:p@res.cloudinary.com/a.jpg"]) {
      assert.equal(ok(media(bad), preview), false, bad);
    }
  }
  assert.match(rules.mediaUrlProblem("https://example.com/a.jpg", { preview: true }), /Preview/);
  assert.doesNotMatch(rules.mediaUrlProblem("https://example.com/a.jpg", { preview: false }), /Preview/);
});

test("validation: stock by type, booking details, and fields a request may not set", () => {
  assert.equal(ok({ variants: [{ label: "A", stockQty: 3 }] }), true);
  assert.equal(ok({ type: "GOODS_DIGITAL", variants: [{ label: "A", stockQty: 3 }] }), false);
  assert.equal(ok({ type: "SERVICE", variants: [{ label: "A", stockQty: 0 }] }), false);
  const service = { durationMinutes: 60, depositBps: 10_000, leadTimeHours: 0 };
  assert.equal(ok({ type: "SERVICE", service }), true);
  assert.equal(ok({ service }), false);
  assert.equal(ok({ type: "SERVICE", service: { ...service, depositBps: 10_001 } }), false);
  for (const extra of [{ status: "APPROVED" }, { sellerId: "s2" }, { slug: "x" }, { variants: [{ label: "A", reservedQty: 0 }] }]) assert.equal(ok(extra), false);
});

test("slugs from titles are always valid", () => {
  assert.equal(slugFromTitle("Jane's Caf\u00e9 Candle!", "listing"), "janes-cafe-candle");
  assert.equal(slugFromTitle("\u65e5\u672c", "listing"), "listing");
  assert.equal(slugFromTitle("Admin", "listing"), "listing-admin");
  assert.equal(slugFromTitle("Hi", "listing"), "listing-hi");
  for (const t of ["", "--", "a".repeat(200), ("a".repeat(59) + " b").repeat(2), "cart", "50% off & more"]) assert.equal(slugProblem(slugFromTitle(t, "listing")), null, t);
});

test("a taken slug gets the next free number and stays findable by prefix", () => {
  assert.equal(firstFreeSlug("candle", new Set()), "candle");
  assert.equal(firstFreeSlug("candle", new Set(["candle", "candle-2", "candle-4"])), "candle-3");
  const long = "a".repeat(49) + "-" + "b".repeat(10);
  const taken = new Set([long]);
  for (let i = 0; i < 120; i++) {
    const next = firstFreeSlug(long, taken);
    assert.equal(slugProblem(next), null, next);
    assert.ok(next.startsWith(slugSearchPrefix(long)), next);
    assert.equal(taken.has(next), false);
    taken.add(next);
  }
});

test("service area: each territory is read by its own scope", () => {
  const t = (scope, over = {}) => ({ territory: { scope, status: "ACTIVE", state: null, county: null, city: null, zip: null, ...over } });
  const home = { state: "PA", city: "Carlisle", zip: "17013-1234", county: "Cumberland" };
  const hit = (territory, address = {}) => serviceAreaMatches({ territories: [].concat(territory) }, { ...home, ...address });
  assert.equal(hit([]), false);
  assert.equal(hit(t("ZIP", { zip: "17013" })), true);
  assert.equal(hit(t("ZIP", { zip: "17015", city: "Carlisle", state: "PA" })), false);
  assert.equal(hit(t("ZIP")), false);
  assert.equal(hit(t("ZIP"), { zip: "" }), false);
  assert.equal(hit(t("CITY", { city: " carlisle ", state: "Pennsylvania" })), true);
  assert.equal(hit(t("CITY", { city: "Carlisle", state: "PA" }), { state: "KY" }), false);
  assert.equal(hit(t("CITY", { state: "PA" }), { city: "" }), false);
  assert.equal(hit(t("COUNTY", { county: "Cumberland County", state: "PA" })), true);
  assert.equal(hit(t("COUNTY", { county: "Cumberland County", state: "PA" }), { county: null }), false);
  assert.equal(hit(t("COUNTY", { county: "Cumberland County", state: "NJ" })), false);
  assert.equal(hit(t("COUNTY", { state: "PA" }), { county: "" }), false);
  assert.equal(hit(t("STATE", { state: "pa" })), true);
  assert.equal(hit(t("STATE", { state: "Southeast" }), { state: "Southeast" }), false);
  assert.equal(hit(t("STATE", { state: "PA", status: "INACTIVE" })), false);
  assert.equal(hit(t("NATIONAL")), false);
  assert.equal(hit([t("STATE", { state: "NJ" }), t("ZIP", { zip: "17013" })]), true);
});

test("search only ever sees approved listings from active sellers", () => {
  assert.deepEqual(listingSearchWhere({}), { status: "APPROVED", seller: { status: "ACTIVE", isTest: false }, category: { active: true, OR: [{ parentId: null }, { parent: { active: true } }] } });
  const where = listingSearchWhere({ q: "  bees  50%_ ", categoryId: "c", type: "SERVICE", sellerId: "s" });
  assert.equal(where.status, "APPROVED");
  assert.deepEqual(where.seller, { status: "ACTIVE", isTest: false });
  assert.deepEqual(listingSearchWhere({ includeTestSellers: true }).seller, { status: "ACTIVE" });
  assert.deepEqual(listingSearchWhere({ categoryIds: ["a", "b"], categoryId: "c" }).categoryId, { in: ["a", "b"] });
  assert.deepEqual([where.categoryId, where.type, where.sellerId], ["c", "SERVICE", "s"]);
  assert.deepEqual(where.AND.map((a) => a.OR[0].title.contains), ["bees", "50\\%\\_"]);
  assert.equal(where.AND[0].OR[1].description.mode, "insensitive");
  assert.equal(escapeLike("a\\b"), "a\\\\b");
});

test("search pages are capped at 24", () => {
  assert.deepEqual(listingSearchPage({}), { page: 1, pageSize: 24, skip: 0 });
  assert.deepEqual(listingSearchPage({ page: 3, pageSize: 500 }), { page: 3, pageSize: 24, skip: 48 });
  assert.deepEqual(listingSearchPage({ page: -4, pageSize: 0 }), { page: 1, pageSize: 1, skip: 0 });
  assert.deepEqual(listingSearchPage({ page: NaN }), { page: 1, pageSize: 24, skip: 0 });
});
