// Public storefront (SP-M2d): visibility rules, what a visitor may be told, search input and the API.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/storefront-core.ts");
const select = await loadTs("src/lib/market/storefront-select.ts");
const {
  testSellersVisible, robotsContent, stockView, stockLabel, listingStock, toPublicListing, toPublicCard, safeJsonLd, listingJsonLd, centsToDecimal,
  parseSearchParams, lenientSearchParams, buyAction, toCartOptions, shippingNote, priceText, durationText, depositText, leadTimeText, freeCancelText, safeImageUrl, siteOrigin,
  LOW_STOCK_THRESHOLD, SELLER_PROVIDED_LABEL,
} = core;

// ---- who sees what ---------------------------------------------------------

test("test sellers show on Preview and for admins, never to the public on production", () => {
  assert.equal(testSellersVisible({ vercelEnv: "production" }, false), false);
  assert.equal(testSellersVisible({ vercelEnv: "production" }, true), true);
  assert.equal(testSellersVisible({ vercelEnv: "preview" }, false), true);
  assert.equal(testSellersVisible({ vercelEnv: null }, false), true);
  assert.equal(testSellersVisible({}, false), true);
  for (const vercelEnv of [undefined, "Production"]) assert.equal(testSellersVisible({ vercelEnv, onVercel: true }, false), false, "an unclear site counts as production");
});

test("search engines are only let in on production, with the market on, and no test seller", () => {
  assert.equal(robotsContent({ vercelEnv: "production" }, true, false), "index,follow");
  assert.equal(robotsContent({ vercelEnv: "production" }, false, false), "noindex,nofollow");
  assert.equal(robotsContent({ vercelEnv: "production" }, true, true), "noindex,nofollow");
  assert.equal(robotsContent({ vercelEnv: "preview" }, true, false), "noindex,nofollow");
  assert.equal(robotsContent({}, true, false), "noindex,nofollow");
});

test("only the allowed image host is ever shown", () => {
  assert.equal(safeImageUrl("https://res.cloudinary.com/demo/image/upload/a.jpg"), "https://res.cloudinary.com/demo/image/upload/a.jpg");
  for (const bad of ["http://res.cloudinary.com/a.jpg", "https://evil.example/a.jpg", "javascript:alert(1)", "https://user:pw@res.cloudinary.com/a.jpg", "", null, undefined]) assert.equal(safeImageUrl(bad), null, String(bad));
  assert.equal(siteOrigin({ appUrl: null, authUrl: null }), "https://fixernation.org");
  assert.equal(siteOrigin({ appUrl: "https://x.example/", authUrl: "https://y.example" }), "https://x.example");
});

// ---- stock -----------------------------------------------------------------

test("stock shows a count only at five or fewer", () => {
  assert.equal(LOW_STOCK_THRESHOLD, 5);
  assert.deepEqual(stockView(null, 0), { state: "in", left: null });
  assert.deepEqual(stockView(25, 0), { state: "in", left: null });
  assert.deepEqual(stockView(6, 0), { state: "in", left: null });
  assert.deepEqual(stockView(5, 0), { state: "low", left: 5 });
  assert.deepEqual(stockView(8, 3), { state: "low", left: 5 });
  assert.deepEqual(stockView(8, 2), { state: "in", left: null });
  assert.deepEqual(stockView(1, 0), { state: "low", left: 1 });
  assert.deepEqual(stockView(3, 3), { state: "out", left: null });
  assert.deepEqual(stockView(3, 9), { state: "out", left: null });
  assert.deepEqual(stockView(0, 0), { state: "out", left: null });
  assert.equal(stockLabel(stockView(4, 0)), "Only 4 left");
  assert.equal(stockLabel(stockView(40, 0)), "In stock");
  assert.equal(stockLabel(stockView(0, 0)), "Sold out");
});

test("a listing with several options is sold out only when every option is", () => {
  const out = stockView(0, 0), low = stockView(2, 0), many = stockView(50, 0);
  assert.equal(listingStock([out, out]).state, "out");
  assert.equal(listingStock([out, low]).state, "in");
  assert.deepEqual(listingStock([out, low]), { state: "in", left: null });
  assert.deepEqual(listingStock([low]), { state: "low", left: 2 });
  assert.equal(listingStock([many]).state, "in");
  assert.equal(listingStock([]).state, "in");
});

// ---- wording ---------------------------------------------------------------

test("prices, shipping and service wording", () => {
  assert.equal(priceText(1800, 1800), "$18.00");
  assert.equal(priceText(1800, 2450), "$18.00 to $24.50");
  assert.deepEqual(shippingNote({ flatRateCents: 600, freeOverCents: 7500 }, "GOODS_PHYSICAL"), { flat: "plus $6.00 shipping", freeOver: "Free shipping on orders of $75.00 or more" });
  assert.deepEqual(shippingNote({ flatRateCents: 600, freeOverCents: null }, "GOODS_PHYSICAL"), { flat: "plus $6.00 shipping", freeOver: null });
  assert.deepEqual(shippingNote({ flatRateCents: 0, freeOverCents: 5000 }, "GOODS_PHYSICAL"), { flat: "Free shipping", freeOver: null });
  assert.equal(shippingNote(null, "GOODS_PHYSICAL"), null);
  assert.equal(shippingNote({ flatRateCents: 600, freeOverCents: null }, "GOODS_DIGITAL"), null);
  assert.equal(shippingNote({ flatRateCents: 600, freeOverCents: null }, "SERVICE"), null);
  assert.equal(durationText(90), "1 hr 30 min");
  assert.equal(durationText(45), "45 min");
  assert.equal(durationText(120), "2 hours");
  assert.equal(depositText(2500), "25% deposit when you book");
  assert.equal(depositText(0), "No deposit");
  assert.equal(depositText(10000), "Paid in full when you book");
  assert.equal(leadTimeText(24), "Book at least 24 hours ahead");
  assert.equal(leadTimeText(72), "Book at least 3 days ahead");
  assert.equal(leadTimeText(0), null);
  assert.equal(freeCancelText(48), "Free to cancel up to 48 hours before the start");
  assert.equal(freeCancelText(null), null);
});

test("physical goods and services can be bought, and only once that is open", () => {
  const off = { checkoutOpen: false, bookingOpen: false };
  const on = { checkoutOpen: true, bookingOpen: true };
  assert.deepEqual(buyAction("GOODS_PHYSICAL", on), { available: true, label: "Add to cart" });
  assert.deepEqual(buyAction("GOODS_PHYSICAL", off), { available: false, label: "Checkout opens soon" });
  for (const flags of [off, on]) {
    assert.deepEqual(buyAction("GOODS_DIGITAL", flags), { available: false, label: "Checkout opens soon" });
  }
  assert.deepEqual(buyAction("SERVICE", on), { available: true, label: "Book" });
  // A deposit is paid through checkout, so a booking needs both.
  for (const flags of [off, { ...on, checkoutOpen: false }, { ...on, bookingOpen: false }]) assert.deepEqual(buyAction("SERVICE", flags), { available: false, label: "Booking opens soon" });
});

test("cart options carry the option id and nothing private", () => {
  assert.deepEqual(toCartOptions(dirtyRow()), [
    { variantId: "v1", label: "Small", priceCents: 1800, stock: { state: "in", left: null } },
    { variantId: "v2", label: "Large", priceCents: 2400, stock: { state: "low", left: 3 } },
  ]);
});

// ---- the public data whitelist ----------------------------------------------

const SECRET = {
  email: "seller@secret.example", stripe: "acct_SECRET123", owner: "cuid-owner-user-77", reviewer: "cuid-admin-reviewer-9",
  reason: "Rejected earlier for secret reasons", zip: "99999-SECRET", taxCode: "txcd_SECRET",
};
const dirtyRow = () => ({
  id: "cuid-listing-1", sellerId: "cuid-seller-1", categoryId: "cuid-cat-1", status: "APPROVED",
  type: "GOODS_PHYSICAL", title: "Soy candle", slug: "soy-candle", description: "Hand poured.\n</script><script>alert(1)</script>",
  priceCents: 1800, currency: "usd", handlingDays: 2, taxCode: SECRET.taxCode,
  reviewedBy: SECRET.reviewer, reviewedAt: new Date(), rejectionReason: SECRET.reason, unpublishedBy: "ADMIN", unpublishReason: "x",
  category: { id: "cuid-cat-1", name: "Home", slug: "home", taxCode: SECRET.taxCode, parent: { id: "p1", name: "Goods", slug: "goods", taxCode: "x" } },
  seller: {
    id: "cuid-seller-1", displayName: "Wax & Wick", slug: "wax-wick", bio: "We make candles.", logoUrl: "https://res.cloudinary.com/demo/logo.png",
    email: SECRET.email, ownerUserId: SECRET.owner, stripeAccountId: SECRET.stripe, stripeDetailsSubmitted: true, isTest: false,
    suspendedReason: "secret", agreementAcceptedVersion: 3, tier: "NEW",
  },
  media: [
    { id: "m1", kind: "IMAGE", url: "https://res.cloudinary.com/demo/image/upload/a.jpg", sortOrder: 0 },
    { id: "m2", kind: "VIDEO", url: "https://res.cloudinary.com/demo/video/upload/v.mp4", sortOrder: 1 },
    { id: "m3", kind: "IMAGE", url: "https://evil.example/tracker.png", sortOrder: 2 },
  ],
  shippingProfile: { id: "sp1", sellerId: "cuid-seller-1", flatRateCents: 600, freeOverCents: 7500, handlingDays: 3, shipFromZip: SECRET.zip },
  variants: [
    { id: "v1", sku: "SKU-SECRET", label: "Small", priceCents: null, stockQty: 9137, reservedQty: 4242, active: true },
    { id: "v2", sku: null, label: "Large", priceCents: 2400, stockQty: 10, reservedQty: 7, active: true },
  ],
  serviceDetail: null,
  territories: [],
});

const DENY_KEYS = [
  "id", "sellerId", "categoryId", "email", "ownerUserId", "stripeAccountId", "stripeDetailsSubmitted", "reservedQty", "stockQty", "reviewedBy", "reviewedAt",
  "rejectionReason", "unpublishedBy", "unpublishReason", "taxCode", "shipFromZip", "sku", "isTest", "suspendedReason", "agreementAcceptedVersion", "tier", "status",
];
function keysOf(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) { out.add(k); keysOf(v, out); }
  return out;
}
const DENY_VALUES = [...Object.values(SECRET), "cuid-seller-1", "cuid-listing-1", "SKU-SECRET", "9137", "4242"];

function assertClean(text, label) {
  for (const v of DENY_VALUES) assert.equal(text.includes(v), false, label + " leaks " + v);
}

test("a listing page's data carries none of the private keys or values", () => {
  const listing = toPublicListing(dirtyRow());
  const props = { meta: { robots: "noindex,nofollow", origin: "https://fixernation.org" }, listing, checkoutOpen: false, bookingOpen: false, jsonLd: listingJsonLd(listing, "https://fixernation.org") };
  const text = JSON.stringify(props);
  const keys = keysOf(JSON.parse(text));
  for (const k of DENY_KEYS) assert.equal(keys.has(k), false, "has key " + k);
  assertClean(text, "listing props");
  // The exact counts stay private; the plain states are shown.
  assert.deepEqual(listing.variants.map((v) => [v.label, v.priceCents, v.stock]), [["Small", 1800, { state: "in", left: null }], ["Large", 2400, { state: "low", left: 3 }]]);
  assert.deepEqual([listing.minCents, listing.maxCents], [1800, 2400]);
  assert.deepEqual(listing.shipping, { flat: "plus $6.00 shipping", freeOver: "Free shipping on orders of $75.00 or more" });
  // A video, and a picture from another host, never reach the page.
  assert.deepEqual(listing.images, ["https://res.cloudinary.com/demo/image/upload/a.jpg"]);
});

test("a card carries only what the grid shows", () => {
  const card = toPublicCard({ ...dirtyRow(), media: [{ url: "https://res.cloudinary.com/demo/a.jpg", id: "m1" }] });
  const text = JSON.stringify(card);
  const keys = keysOf(card);
  for (const k of DENY_KEYS) assert.equal(keys.has(k), false, "has key " + k);
  assertClean(text, "card");
  assert.deepEqual(Object.keys(card).sort(), ["categoryName", "categorySlug", "imageUrl", "maxCents", "minCents", "sellerName", "sellerSlug", "slug", "title", "type"]);
});

test("a service shows deposit, length, notes and its area, with no verified badge", () => {
  const row = {
    ...dirtyRow(), type: "SERVICE", shippingProfile: null, variants: [], handlingDays: null,
    serviceDetail: { durationMinutes: 90, depositBps: 2500, cancelFreeHours: 48, cancelPolicyNote: "Text us.", leadTimeHours: 24, licenseNote: "PA 12345", insuranceNote: "Insured", serviceAreaNote: "Carlisle only", id: "sd1", listingId: "cuid-listing-1" },
    territories: [{ territory: { name: "Carlisle, PA", status: "ACTIVE", notes: "private" } }, { territory: { name: "Closed area", status: "INACTIVE" } }],
  };
  const l = toPublicListing(row);
  assert.deepEqual(l.service, {
    duration: "1 hr 30 min", deposit: "25% deposit when you book", leadTime: "Book at least 24 hours ahead", freeCancel: "Free to cancel up to 48 hours before the start",
    cancelPolicyNote: "Text us.", licenseNote: "PA 12345", insuranceNote: "Insured", serviceAreaNote: "Carlisle only", areas: ["Carlisle, PA"],
  });
  assert.equal(l.shipping, null);
  assert.deepEqual(l.stock, { state: "in", left: null });
  assert.equal(JSON.stringify(l).includes("private"), false);
  assert.equal(/verified/i.test(JSON.stringify(l)), false);
});

test("(U7) seller-written license and insurance text is labelled, and no verified badge can sit beside it", () => {
  assert.equal(SELLER_PROVIDED_LABEL, "Provided by the seller, not checked");
  const page = fs.readFileSync(new URL("../../src/pages/market/l/[slug].tsx", import.meta.url), "utf8");
  assert.ok(page.includes("SELLER_PROVIDED_LABEL"));
  // Both notes go through the one component that prints the label after the text.
  assert.match(page, /licenseNote && <Fact term="License details"><SellerWritten text=\{s\.licenseNote\} \/><\/Fact>/);
  assert.match(page, /insuranceNote && <Fact term="Insurance details"><SellerWritten text=\{s\.insuranceNote\} \/><\/Fact>/);
  assert.match(page, /function SellerWritten[\s\S]*?\{text\}[\s\S]*?\{SELLER_PROVIDED_LABEL\}/);
  // No other place prints a seller note, and the page has no verified badge to put near one.
  assert.equal(page.match(/\bs\.(licenseNote|insuranceNote)\b/g).length, 4);
  assert.equal(/verified|certified|checked by/i.test(page.replace(SELLER_PROVIDED_LABEL, "")), false);
});

test("the queries never ask for the private columns", () => {
  const deny = /stripe|email|owner|review|terms|commission|taxCode|shipFromZip|sku|reject|unpublish|suspend|agreement|tier|status/i;
  const names = (obj, out = []) => { for (const [k, v] of Object.entries(obj)) { out.push(k); if (v && typeof v === "object" && !Array.isArray(v)) names(v, out); } return out; };
  const card = names(select.CARD_SELECT);
  for (const k of card) assert.equal(deny.test(k), false, "card select has " + k);
  for (const k of ["id", "sellerId", "stockQty", "reservedQty", "isTest"]) assert.equal(card.includes(k), false, "card select has " + k);
  // The detail query reads stock and the test flag so they can be turned into words, and the mapper drops them.
  // (status is the service area's own status, used to leave out closed areas.)
  const detail = names(select.DETAIL_SELECT).filter((k) => !["stockQty", "reservedQty", "isTest", "status"].includes(k));
  for (const k of detail) assert.equal(deny.test(k), false, "detail select has " + k);
  assert.equal(names(select.DETAIL_SELECT).includes("email"), false);
  const seller = names(select.SELLER_SELECT).filter((k) => !["id", "isTest"].includes(k));
  for (const k of seller) assert.equal(deny.test(k), false, "seller select has " + k);
});

// ---- schema.org -------------------------------------------------------------

test("JSON-LD cannot close its own script tag", () => {
  const out = safeJsonLd({ name: "</script><script>alert(1)</script>", other: "a & b \u2028 c" });
  assert.equal(out.includes("<"), false);
  assert.equal(out.includes(">"), false);
  assert.equal(out.includes("\u2028"), false);
  assert.equal(JSON.parse(out).name, "</script><script>alert(1)</script>");
});

test("a goods listing is a Product and a service is a Service, with prices from cents", () => {
  assert.equal(centsToDecimal(1800), "18.00");
  assert.equal(centsToDecimal(5), "0.05");
  assert.equal(centsToDecimal(100001), "1000.01");
  const goods = listingJsonLd(toPublicListing(dirtyRow()), "https://fixernation.org");
  assert.equal(goods["@type"], "Product");
  assert.equal(goods.url, "https://fixernation.org/market/l/soy-candle");
  assert.equal(goods.offers["@type"], "AggregateOffer");
  assert.deepEqual([goods.offers.lowPrice, goods.offers.highPrice, goods.offers.priceCurrency], ["18.00", "24.00", "USD"]);
  assert.equal(goods.offers.availability, "https://schema.org/InStock");
  assert.equal(goods.brand.name, "Wax & Wick");
  const row = { ...dirtyRow(), type: "SERVICE", variants: [], shippingProfile: null, serviceDetail: { durationMinutes: 60, depositBps: 0, cancelFreeHours: null, cancelPolicyNote: null, leadTimeHours: 0, licenseNote: null, insuranceNote: null, serviceAreaNote: null }, territories: [{ territory: { name: "Carlisle, PA", status: "ACTIVE" } }] };
  const svc = listingJsonLd(toPublicListing(row), "https://fixernation.org");
  assert.equal(svc["@type"], "Service");
  assert.equal(svc.offers["@type"], "Offer");
  assert.equal(svc.offers.price, "18.00");
  assert.deepEqual(svc.areaServed, ["Carlisle, PA"]);
  const soldOut = listingJsonLd(toPublicListing({ ...dirtyRow(), variants: [{ label: "A", priceCents: null, stockQty: 0, reservedQty: 0 }] }), "https://x.example");
  assert.equal(soldOut.offers.availability, "https://schema.org/OutOfStock");
});

// ---- search input ------------------------------------------------------------

test("search input is checked and has no sort field", () => {
  const ok = (q) => parseSearchParams(q);
  assert.deepEqual(ok({}), { ok: true, value: {} });
  assert.deepEqual(ok({ q: "  candle ", page: "2", type: "SERVICE", category: "home-goods", seller: "wax-wick" }).value, { q: "candle", page: 2, type: "SERVICE", category: "home-goods", seller: "wax-wick" });
  assert.equal(ok({ q: "a".repeat(100) }).ok, true);
  assert.equal(ok({ q: "a".repeat(101) }).ok, false);
  for (const bad of [{ page: "0" }, { page: "10001" }, { page: "abc" }, { page: "1.5" }, { type: "NOPE" }, { category: "Has Spaces" }, { seller: "../x" }, { q: ["a", "b"] }]) assert.equal(ok(bad).ok, false, JSON.stringify(bad));
  // Empty form fields are fine, and a sort or page size from the visitor is dropped.
  assert.deepEqual(ok({ q: "", type: "" }).value, {});
  const sneaky = ok({ q: "x", sort: "priceCents", orderBy: "id", pageSize: "500", take: "999" }).value;
  assert.deepEqual(sneaky, { q: "x" });
});

test("pages fall back instead of failing on a bad value", () => {
  assert.deepEqual(lenientSearchParams({ q: "x".repeat(150), page: "zzz", type: "NOPE" }), { q: "x".repeat(100) });
  assert.deepEqual(lenientSearchParams({ q: ["a", "b"], page: "3" }), { q: "a", page: 3 });
  assert.deepEqual(lenientSearchParams({}), {});
});

// ---- loaders and the API against a fake database --------------------------------

function matches(row, where) {
  return Object.entries(where).every(([key, want]) => {
    if (key === "AND") return want.every((w) => matches(row, w));
    if (key === "OR") return want.some((w) => matches(row, w));
    const have = row[key];
    if (want !== null && typeof want === "object" && "in" in want) return want.in.includes(have);
    if (want !== null && typeof want === "object" && "contains" in want) return String(have ?? "").toLowerCase().includes(want.contains.toLowerCase());
    if (want !== null && typeof want === "object") return have !== null && have !== undefined && matches(have, want);
    return have === want;
  });
}

function world() {
  const seller = (over = {}) => ({ id: "s1", displayName: "Wax & Wick", slug: "wax-wick", bio: null, logoUrl: null, status: "ACTIVE", isTest: false, ...over });
  const category = (over = {}) => ({ id: "c1", name: "Home", slug: "home", active: true, parentId: null, parent: null, ...over });
  const listing = (slug, over = {}) => {
    const cat = { ...category(), ...(over.category ?? {}) };
    return { ...dirtyRow(), id: "id-" + slug, slug, title: "Item " + slug, status: "APPROVED", seller: seller(), ...over, category: cat, categoryId: cat.id };
  };
  const rows = [
    listing("live"),
    listing("pending", { status: "PENDING_REVIEW" }),
    listing("unpublished", { status: "UNPUBLISHED" }),
    listing("suspended", { seller: seller({ status: "SUSPENDED" }) }),
    listing("test-seller", { seller: seller({ isTest: true, slug: "test-shop", id: "s2" }) }),
    listing("cat-off", { category: { active: false } }),
    listing("parent-off", { category: { parentId: "p", parent: { active: false } } }),
    listing("child-ok", { category: { id: "c2", slug: "kid", parentId: "c1", parent: { active: true } } }),
  ];
  const calls = { findMany: [], count: [] };
  const flags = [{ key: "market.enabled", value: "1" }];
  const db = {
    setting: { findMany: async () => flags },
    marketListing: {
      findFirst: async ({ where }) => structuredClone(rows.find((r) => matches(r, where)) ?? null),
      // Badges: a credential lookup that finds nothing, because credentials are closed in these tests.
      findUnique: async ({ where }) => { const r = rows.find((x) => matches(x, where)); return r ? { type: r.type, seller: { id: r.seller.id, timezone: "America/New_York" }, territories: [] } : null; },
      count: async ({ where }) => { calls.count.push(where); return rows.filter((r) => matches(r, where)).length; },
      findMany: async (args) => { calls.findMany.push(args); return structuredClone(rows.filter((r) => matches(r, args.where)).slice(args.skip ?? 0, (args.skip ?? 0) + args.take)); },
    },
    marketCategory: {
      findMany: async () => [{ name: "Home", slug: "home" }],
      findFirst: async ({ where }) => {
        const all = [category(), category({ id: "c2", slug: "kid", name: "Kid", parentId: "c1", parent: { active: true } }), category({ id: "c3", slug: "off", active: false })];
        const hit = all.find((c) => matches(c, where));
        return hit ? { ...hit, children: hit.id === "c1" ? [{ id: "c2", name: "Kid", slug: "kid" }] : [] } : null;
      },
    },
    seller: { findFirst: async ({ where }) => [seller(), seller({ id: "s2", slug: "test-shop", isTest: true }), seller({ id: "s3", slug: "gone", status: "SUSPENDED" })].find((s) => matches(s, where)) ?? null },
  };
  return { rows, calls, flags, db };
}

function loadStore(w, extra = {}) {
  const state = { sessionCalls: 0, limited: false };
  const stubs = {
    "@/lib/db": { db: w.db },
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => { state.sessionCalls += 1; return extra.session ?? null; } },
    "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: !state.limited, remaining: 1 }), getClientIp: () => "1.2.3.4" },
  };
  return { state, stubs, store: loadServer("src/lib/market/storefront.ts", stubs) };
}

async function withEnv(env, fn) {
  const before = { v: process.env.VERCEL_ENV, u: process.env.FNO_MARKET_PROD_UNLOCK };
  const put = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  put("VERCEL_ENV", env.VERCEL_ENV); put("FNO_MARKET_PROD_UNLOCK", env.FNO_MARKET_PROD_UNLOCK);
  try { return await fn(); } finally { put("VERCEL_ENV", before.v); put("FNO_MARKET_PROD_UNLOCK", before.u); }
}

test("a listing page is found only when approved, from an active seller, in open categories", async () => {
  const w = world();
  const { store } = loadStore(w);
  const found = async (slug, includeTest = false) => (await store.loadListing(slug, includeTest)) !== null;
  assert.equal(await found("live"), true);
  assert.equal(await found("child-ok"), true);
  for (const slug of ["pending", "unpublished", "suspended", "cat-off", "parent-off", "nope"]) assert.equal(await found(slug), false, slug);
  assert.equal(await found("test-seller", false), false);
  assert.equal(await found("test-seller", true), true);
  // What comes back is the safe shape, with the test flag kept apart from it.
  const r = await store.loadListing("test-seller", true);
  assert.equal(r.isTestSeller, true);
  const text = JSON.stringify(r.listing);
  assertClean(text, "loaded listing");
  assert.equal(keysOf(r.listing).has("isTest"), false);
  assert.deepEqual([r.checkoutOpen, r.bookingOpen], [false, false]);
});

test("test sellers are hidden from the public on production and shown to admins", async () => {
  const prod = { VERCEL_ENV: "production", FNO_MARKET_PROD_UNLOCK: "1" };
  await withEnv(prod, async () => {
    const pub = loadStore(world());
    assert.equal(await pub.store.showTestSellers({}, {}), false);
    const admin = loadStore(world(), { session: { user: { adminRole: "ADMIN" } } });
    assert.equal(await admin.store.showTestSellers({}, {}), true);
    const notAdmin = loadStore(world(), { session: { user: { adminRole: "NONE", role: "MEMBER" } } });
    assert.equal(await notAdmin.store.showTestSellers({}, {}), false);
    // The public search on production leaves test sellers out; an admin's search keeps them.
    const w = world();
    const s = loadStore(w).store;
    assert.deepEqual((await s.searchPublic({}, false)).cards.map((c) => c.slug), ["live", "child-ok"]);
    assert.equal((await s.searchPublic({}, true)).cards.some((c) => c.sellerSlug === "test-shop"), true);
    assert.equal(await s.loadSeller("test-shop", {}, false), null);
    assert.notEqual(await s.loadSeller("test-shop", {}, true), null);
  });
  await withEnv({ VERCEL_ENV: "preview" }, async () => {
    const p = loadStore(world());
    assert.equal(await p.store.showTestSellers({}, {}), true);
    assert.equal(p.state.sessionCalls, 0, "no session lookup is needed off production");
  });
});

test("browse and search list approved listings only, newest first, 24 at most", async () => {
  const w = world();
  const { store } = loadStore(w);
  const all = await store.searchPublic({}, false);
  assert.deepEqual(all.cards.map((c) => c.slug), ["live", "child-ok"]);
  assert.equal(all.total, 2);
  assert.equal((await store.searchPublic({ q: "item live" }, false)).cards.length, 1);
  assert.equal((await store.searchPublic({ category: "off" }, false)).total, 0);
  assert.equal((await store.searchPublic({ category: "nope" }, false)).total, 0);
  assert.equal((await store.searchPublic({ seller: "gone" }, false)).total, 0);
  // A parent category includes its open subcategories.
  assert.deepEqual((await store.searchPublic({ category: "home" }, false)).cards.map((c) => c.slug), ["live", "child-ok"]);
  assert.deepEqual((await store.searchPublic({ category: "kid" }, false)).cards.map((c) => c.slug), ["child-ok"]);
  for (const call of w.calls.findMany) assert.ok(call.take <= 24);
  assert.deepEqual(w.calls.findMany[0].orderBy, [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }]);
  const home = await store.loadHome(false);
  assert.equal(w.calls.findMany.at(-1).take, 12);
  assert.deepEqual(home.categories, [{ name: "Home", slug: "home" }]);
  assert.ok(home.newest.every((c) => !("id" in c)));
});

function apiCall(handler, { method = "GET", query = {} } = {}) {
  const out = { headers: {}, status: 200, body: undefined };
  const res = {
    setHeader: (k, v) => { out.headers[k] = v; },
    status(code) { out.status = code; return this; },
    json(body) { out.body = body; return this; },
  };
  return handler({ method, query, headers: {}, socket: {} }, res).then(() => out);
}

test("the search API: 404 when off, GET only, validated, rate limited, capped", async () => {
  const w = world();
  w.flags.length = 0;
  const off = loadStore(w);
  const offApi = loadServer("src/pages/api/market/search.ts", off.stubs).default;
  assert.equal((await apiCall(offApi)).status, 404);
  assert.equal((await apiCall(offApi, { method: "POST" })).status, 404);

  w.flags.push({ key: "market.enabled", value: "1" });
  const on = loadStore(w);
  const api = loadServer("src/pages/api/market/search.ts", on.stubs).default;
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await apiCall(api, { method });
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.Allow, "GET");
  }
  const ok = await apiCall(api, { query: { q: "item", pageSize: "500", sort: "priceCents" } });
  assert.equal(ok.status, 200);
  // Off production, test sellers show too.
  assert.deepEqual(ok.body.listings.map((c) => c.slug), ["live", "test-seller", "child-ok"]);
  assert.equal(ok.body.pageSize, 24);
  assert.equal(ok.headers["Cache-Control"], "private, no-store");
  assert.equal(ok.headers["X-Robots-Tag"], "noindex, nofollow");
  const text = JSON.stringify(ok.body);
  assertClean(text, "search response");
  for (const k of DENY_KEYS) assert.equal(keysOf(ok.body).has(k), false, "response has " + k);
  assert.equal(w.calls.findMany.every((c) => c.take <= 24 && !JSON.stringify(c.orderBy).includes("priceCents")), true);

  assert.equal((await apiCall(api, { query: { q: "x".repeat(101) } })).status, 400);
  assert.equal((await apiCall(api, { query: { page: "0" } })).status, 400);
  assert.equal((await apiCall(api, { query: { type: "DROP" } })).status, 400);
  on.state.limited = true;
  const limited = await apiCall(api, { query: { q: "item" } });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers["Retry-After"], "60");
});
