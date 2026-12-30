import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const rules = await loadTs("src/lib/market/listing-rules.ts");
const { listingSchema } = await loadTs("src/lib/market/listing-input.ts");
const { goLiveProblems } = await loadTs("src/lib/market/listing-gate.ts");
const form = await loadTs("src/lib/market/listing-form.ts");
const { setVariantStock } = await loadTs("src/lib/market/listing-stock.ts");
const { shippingProfileSchema } = await loadTs("src/lib/market/shipping-input.ts");

const STATUSES = ["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "UNPUBLISHED"];

test("a category change counts as material, so a live listing goes back to review", () => {
  const base = { type: "GOODS_PHYSICAL", title: "Candle", description: "Wax", categoryId: "c1", priceCents: 1000, variants: [], media: [] };
  assert.deepEqual(rules.changedMaterialFields(base, { ...base, categoryId: "c2" }), ["category"]);
  assert.deepEqual(rules.changedMaterialFields(base, { ...base }), []);
  assert.ok(rules.MATERIAL_FIELDS.includes("category"));
  assert.deepEqual(STATUSES.map((s) => rules.statusAfterEdit(s, ["category"], null)), ["DRAFT", null, "PENDING_REVIEW", "DRAFT", "DRAFT"]);
});

test("the go-live gate lists everything missing, and passes when nothing is", () => {
  const ready = { sellerStatus: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, categoryActive: true, type: "GOODS_PHYSICAL", depositBps: null, territoryCount: 0, imageCount: 1, hasShippingProfile: true };
  assert.deepEqual(goLiveProblems(ready), []);
  assert.equal(goLiveProblems({ ...ready, sellerStatus: "DRAFT" }).length, 1);
  assert.equal(goLiveProblems({ ...ready, sellerStatus: "SUSPENDED" }).length, 1);
  for (const agreement of ["none_published", "to_sign", "new_version"]) assert.equal(goLiveProblems({ ...ready, agreement }).length, 1, agreement);
  for (const connect of ["not_started", "details_needed", "in_review"]) assert.equal(goLiveProblems({ ...ready, connect }).length, 1, connect);
  assert.equal(goLiveProblems({ ...ready, accountUnusable: true }).length, 1);
  assert.equal(goLiveProblems({ ...ready, categoryActive: false }).length, 1);
  assert.equal(goLiveProblems({ ...ready, sellerStatus: "DRAFT", agreement: "to_sign", connect: "not_started" }).length, 3);
});

test("a service also needs a deposit that can be charged and at least one place", () => {
  const svc = { sellerStatus: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, categoryActive: true, type: "SERVICE", priceCents: 4000, depositBps: 2500, territoryCount: 1, imageCount: 0, hasShippingProfile: false };
  assert.deepEqual(goLiveProblems(svc), []);
  const small50 = ["Set a deposit of at least 50 cents, or ask for the full price up front."];
  assert.deepEqual(goLiveProblems({ ...svc, depositBps: 0 }), small50);
  assert.deepEqual(goLiveProblems({ ...svc, priceCents: 197 }), small50, "25% is 49 cents");
  assert.deepEqual(goLiveProblems({ ...svc, priceCents: 198 }), [], "49.5 cents rounds up to 50");
  assert.deepEqual(goLiveProblems({ ...svc, priceCents: 49, depositBps: 10_000 }), ["Card payments start at $0.50, so set a price of at least that much."]);
  assert.deepEqual(goLiveProblems({ ...svc, priceCents: 50, depositBps: 10_000 }), []);
  assert.deepEqual(goLiveProblems({ ...svc, depositBps: 10000 }), []);
  const [small, ...more] = goLiveProblems({ ...svc, depositBps: 9900 });
  assert.match(small, /leaves \$0\.40 to pay later/);
  assert.deepEqual(more, []);
  assert.doesNotMatch(small, /escrow|—/i);
  assert.equal(goLiveProblems({ ...svc, priceCents: 4900, depositBps: 9900 }).length, 1);
  assert.deepEqual(goLiveProblems({ ...svc, priceCents: 5000, depositBps: 9900 }), []);
  assert.equal(goLiveProblems({ ...svc, territoryCount: 0 }).length, 1);
  for (const depositBps of [null, -1, 10001, 12.5]) assert.equal(goLiveProblems({ ...svc, depositBps }).length, 1, String(depositBps));
  assert.equal(goLiveProblems({ ...svc, depositBps: null, territoryCount: 0 }).length, 2);
  assert.deepEqual(goLiveProblems({ ...svc, type: "GOODS_DIGITAL", depositBps: null, territoryCount: 0 }), []);
});

test("limits: 200 listings per seller, 20 options and 10 pictures per listing", () => {
  assert.equal(rules.MAX_LISTINGS_PER_SELLER, 200);
  assert.equal(rules.MAX_VARIANTS_PER_LISTING, 20);
  const base = { type: "GOODS_PHYSICAL", title: "Candle", description: "Wax", categoryId: "c1", priceCents: 1800 };
  const parse = (over) => listingSchema({ preview: false }).safeParse({ ...base, ...over }).success;
  const options = (n) => Array.from({ length: n }, (_, i) => ({ label: "Option " + i }));
  assert.equal(parse({ variants: options(20) }), true);
  assert.equal(parse({ variants: options(21) }), false);
  const pics = (n) => Array.from({ length: n }, (_, i) => ({ kind: "IMAGE", url: "https://res.cloudinary.com/demo/a" + i + ".jpg" }));
  assert.equal(parse({ media: pics(10) }), true);
  assert.equal(parse({ media: pics(11) }), false);
});

test("allowed media hosts match what next.config.js lets the browser load", () => {
  const config = fs.readFileSync(new URL("../../next.config.js", import.meta.url), "utf8");
  const directive = (name) => new RegExp('"' + name + " ([^\"]*)\"").exec(config)?.[1] ?? "";
  for (const host of rules.ALLOWED_MEDIA_HOSTS) {
    assert.ok(directive("img-src").includes("https://" + host), "img-src lacks " + host);
    assert.ok(directive("media-src").includes("https://" + host), "media-src lacks " + host);
  }
  // And the other way round: any https host the CSP allows for images is one a seller may use.
  // The Metricool tracking pixel is allowed as an image source but isn't a place a seller can host media.
  const NOT_MEDIA = ["tracker.metricool.com"];
  const csp = (d) => directive(d).split(" ").filter((t) => t.startsWith("https://")).map((t) => t.slice(8)).filter((h) => !NOT_MEDIA.includes(h));
  assert.deepEqual([...new Set([...csp("img-src"), ...csp("media-src")])].sort(), [...rules.ALLOWED_MEDIA_HOSTS].sort());
});

test("prices and percents typed by people", () => {
  assert.deepEqual(["12.50", "$12.5", "12", "1,200.00", " 0.99 ", "9999999.99"].map(form.parseDollars), [1250, 1250, 1200, 120000, 99, 999999999]);
  for (const bad of ["", "abc", "12.505", "-1", "1.2.3", "12,5", "$"]) assert.equal(form.parseDollars(bad), null, bad);
  assert.equal(form.formatDollars(1250), "$12.50");
  assert.equal(form.formatDollars(100000), "$1,000.00");
  assert.equal(form.centsToInput(5), "0.05");
  assert.equal(form.centsToInput(null), "");
  assert.deepEqual(["25", "12.5", "0", "100", "100.00", "7.25%"].map(form.parsePercentToBps), [2500, 1250, 0, 10000, 10000, 725]);
  for (const bad of ["", "101", "100.01", "-5", "abc", "1.234"]) assert.equal(form.parsePercentToBps(bad), null, bad);
  assert.deepEqual([0, 2500, 1250, 725].map(form.bpsToInput), ["0", "25", "12.5", "7.25"]);
  assert.equal(form.parseWhole(""), null);
  assert.equal(form.parseWhole(" 12 "), 12);
  assert.ok(Number.isNaN(form.parseWhole("1.5")));
  assert.ok(Number.isNaN(form.parseWhole("-1")));
});

test("the form turns into a request the API accepts, and says what is wrong when it can't", () => {
  const good = { ...form.emptyDraft("GOODS_PHYSICAL"), title: " Candle ", description: "Wax", categoryId: "c1", price: "18", handlingDays: "2" };
  good.variants = [{ label: "Large", sku: "", price: "20.00", stock: "5", active: true }];
  const built = form.buildListingPayload(good);
  assert.equal(built.ok, true);
  assert.equal(built.payload.title, "Candle");
  assert.equal(built.payload.priceCents, 1800);
  assert.deepEqual(built.payload.variants, [{ label: "Large", sku: null, priceCents: 2000, stockQty: 5, active: true }]);
  assert.equal(listingSchema({ preview: false }).safeParse(built.payload).success, true);

  assert.match(form.buildListingPayload({ ...good, price: "twelve" }).error, /price/i);
  assert.match(form.buildListingPayload({ ...good, title: " " }).error, /title/i);
  assert.match(form.buildListingPayload({ ...good, categoryId: "" }).error, /category/i);
  assert.match(form.buildListingPayload({ ...good, variants: [{ ...good.variants[0], stock: "1.5" }] }).error, /stock/i);
  assert.match(form.buildListingPayload({ ...good, variants: [{ ...good.variants[0], label: "" }] }).error, /name/i);

  // Digital goods never send stock, even if the box still has a number from before.
  const digital = form.buildListingPayload({ ...good, type: "GOODS_DIGITAL" });
  assert.equal(digital.payload.variants[0].stockQty, null);
  assert.equal(digital.payload.shippingProfileId, null);

  const svc = { ...form.emptyDraft("SERVICE"), title: "Visit", description: "We fix it", categoryId: "c2", price: "120" };
  assert.match(form.buildListingPayload(svc).error, /minutes/);
  svc.service = { ...svc.service, durationMinutes: "90", depositPercent: "25" };
  const sb = form.buildListingPayload(svc);
  assert.equal(sb.ok, true);
  assert.equal(sb.payload.service.depositBps, 2500);
  assert.equal(listingSchema({ preview: false }).safeParse(sb.payload).success, true);
  assert.match(form.buildListingPayload({ ...svc, service: { ...svc.service, depositPercent: "150" } }).error, /deposit/i);
});

test("a saved listing round-trips through the form", () => {
  const saved = {
    type: "GOODS_PHYSICAL", title: "Candle", description: "Wax", categoryId: "c1", priceCents: 1805, handlingDays: 2, shippingProfileId: "p1",
    variants: [{ id: "v1", label: "Default", sku: null, priceCents: null, stockQty: 0, reservedQty: 3, active: true }],
    media: [{ kind: "IMAGE", url: "https://res.cloudinary.com/demo/a.jpg" }], serviceDetail: null,
  };
  const draft = form.draftFromListing(saved);
  assert.equal(draft.price, "18.05");
  assert.equal(draft.variants[0].stock, "0");
  assert.equal(draft.variants[0].reserved, 3);
  const built = form.buildListingPayload(draft);
  assert.equal(built.payload.priceCents, 1805);
  assert.equal(built.payload.variants[0].id, "v1");
  assert.equal(built.payload.variants[0].stockQty, 0);
});

test("shipping profiles: US ZIP, whole cents, free-over above zero", () => {
  const ok = (over) => shippingProfileSchema.safeParse({ name: "Std", flatRateCents: 600, freeOverCents: null, handlingDays: 2, shipFromZip: "17013", ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ freeOverCents: 7500 }), true);
  assert.equal(ok({ flatRateCents: 0 }), true);
  for (const over of [{ shipFromZip: "1701" }, { shipFromZip: "17013-1234" }, { flatRateCents: -1 }, { flatRateCents: 1.5 }, { freeOverCents: 0 }, { handlingDays: 366 }, { name: " " }, { sellerId: "x" }]) assert.equal(ok(over), false, JSON.stringify(over));
});

// A stand-in for the database that records the statement and says how many rows "matched".
function fakeClient(rows) {
  const calls = [];
  return { calls, $executeRaw: async (strings, ...values) => { calls.push({ sql: strings.join("?").replace(/\s+/g, " "), values }); return rows; } };
}

test("stock: the reserved check is part of the UPDATE, and every id is scoped to the seller", async () => {
  const where = { sellerId: "s1", listingId: "l1", variantId: "v1" };
  const hit = fakeClient(1);
  assert.equal(await setVariantStock(hit, where, 7), true);
  const { sql, values } = hit.calls[0];
  assert.match(sql, /^UPDATE "MarketListingVariant" v SET "stockQty" = \?, "updatedAt" = NOW\(\)/);
  assert.match(sql, /"reservedQty" <= \?$/);
  assert.match(sql, /l\."sellerId" = \?/);
  assert.match(sql, /v\."listingId" = \?/);
  assert.deepEqual(values, [7, "v1", "l1", "s1", 7]);
  assert.equal(hit.calls.length, 1);

  assert.equal(await setVariantStock(fakeClient(0), where, 2), false);

  // Unlimited always applies, so it carries no reserved check.
  const unlimited = fakeClient(1);
  assert.equal(await setVariantStock(unlimited, where, null), true);
  assert.doesNotMatch(unlimited.calls[0].sql, /reservedQty/);
  assert.match(unlimited.calls[0].sql, /SET "stockQty" = NULL/);

  for (const bad of [-1, 1.5, NaN, Infinity, 2 ** 60]) await assert.rejects(() => setVariantStock(fakeClient(1), where, bad), RangeError, String(bad));
});
