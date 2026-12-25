// Checkout against a real, throwaway Postgres. Skipped unless MARKET_TEST_PG_URL is
// set, and it only accepts a local address, so it can't reach a shared database:
//   docker run -d --rm --name market-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16
//   export MARKET_TEST_PG_URL=postgresql://postgres:pw@127.0.0.1:55432/postgres
//   DATABASE_URL=$MARKET_TEST_PG_URL DIRECT_URL=$MARKET_TEST_PG_URL npx prisma db push --skip-generate
// (The full migration history doesn't build from an empty database, so db push it is. That leaves
// out the triggers and partial indexes; run those statements from the market migrations to add them.)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { loadServer, loadTs } from "./_market-load.mjs";

const url = process.env.MARKET_TEST_PG_URL;
const skip = url ? false : "MARKET_TEST_PG_URL isn't set";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("MARKET_TEST_PG_URL must be a local database");

let db, stubs, lib, stock, docs, quoteLib, createSimulatedGateway;
const rnd = () => randomBytes(6).toString("hex");
const BODY = "DRAFT, not counsel reviewed.\n\nTest terms.";
const HASH = createHash("sha256").update(BODY).digest("hex");
let terms;

before(async () => {
  if (skip) return;
  const { PrismaClient } = await import("@prisma/client");
  db = new PrismaClient({ datasourceUrl: url + "?connection_limit=40" });
  stubs = { "@/lib/db": { db } };
  lib = { ...loadServer("src/lib/market/checkout.ts", stubs), ...loadServer("src/lib/market/reservations.ts", stubs) };
  stock = await loadTs("src/lib/market/listing-stock.ts");
  docs = loadServer("src/lib/market/documents.ts", stubs);
  quoteLib = loadServer("src/lib/market/quote.ts", stubs);
  ({ createSimulatedGateway } = await loadTs("src/lib/market/gateway/simulated-core.ts"));
  await db.setting.upsert({ where: { key: "market.rules.reservationMinutes" }, create: { key: "market.rules.reservationMinutes", value: "30" }, update: {} });
  if (!(await db.commercialTerms.findFirst({ where: { scope: "GLOBAL" } }))) {
    await db.commercialTerms.create({ data: { scope: "GLOBAL", version: 1, takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM", effectiveFrom: new Date("2026-01-01"), createdBy: "test" } });
  }
  const doc = (await docs.latestBuyerTerms()) ?? (await db.marketDocument.create({ data: { kind: "BUYER_TERMS", version: 1, title: "Terms", body: BODY, bodyHash: HASH, status: "PUBLISHED", publishedAt: new Date(), createdBy: "test" } }));
  terms = { documentId: doc.id, bodyHash: doc.bodyHash };
  // Checkouts left by an earlier run belong to a gateway that's gone. Keep the sweeps off them.
  await db.marketPayment.updateMany({ where: { status: "OPEN" }, data: { expiresAt: new Date(Date.now() + 9e9) } });
});
after(() => db?.$disconnect());

const user = () => db.user.create({ data: { email: "u-" + rnd() + "@example.test", name: "Test" } });

async function shop() {
  const owner = await user();
  const seller = await db.seller.create({
    data: {
      ownerUserId: owner.id, displayName: "Shop " + rnd(), slug: "shop-" + rnd(), status: "ACTIVE", createdByAdminId: "test", agreementAcceptedVersion: 1,
      stripeAccountId: "acct_sim_" + rnd(), stripeSimulated: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, members: { create: { userId: owner.id, role: "OWNER" } },
    },
  });
  const category = await db.marketCategory.create({ data: { slug: "c-" + rnd(), name: "Goods", taxCode: "txcd_99999999" } });
  const listing = async ({ priceCents = 5000, shipping = 1000, stockQty = 10 } = {}) => {
    const profile = await db.shippingProfile.create({ data: { sellerId: seller.id, name: "Flat", flatRateCents: shipping, handlingDays: 2, shipFromZip: "17013" } });
    const l = await db.marketListing.create({
      data: { sellerId: seller.id, type: "GOODS_PHYSICAL", status: "APPROVED", title: "Item " + rnd(), slug: "i-" + rnd(), description: "x", categoryId: category.id, priceCents, shippingProfileId: profile.id, variants: { create: { label: "Default", stockQty } } },
      include: { variants: true },
    });
    return l.variants[0].id;
  };
  return { owner, seller, listing };
}

function gateway() {
  const map = new Map();
  const gw = createSimulatedGateway({ get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), list: async () => [] }, async () => {});
  const sent = [];
  return { map, sent, gw: { ...gw, createCheckoutSession: (i) => { sent.push(i); return gw.createCheckoutSession(i); } } };
}

async function promo(discountType, discountValue) {
  const code = "T" + rnd().toUpperCase();
  const a = await db.affiliateAssignment.create({ data: { userId: (await user()).id, affiliateType: "AFFILIATE", status: "ACTIVE", assignedBy: "test" } });
  await db.promoCode.create({ data: { code, affiliateId: a.id, discountType, discountValue, stripeCouponId: "co_" + rnd() } });
  return code;
}

const toItems = (pairs) => pairs.map(([variantId, quantity]) => ({ variantId, quantity }));

async function quiet(fn) {
  const real = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = real; }
}

/** What the checkout page would show if nothing were sold out. 0 when there's no total to show. */
async function shownTotal(items, buyerId, promoCode) {
  const plenty = { findMany: async (a) => (await db.marketListingVariant.findMany(a)).map((v) => ({ ...v, stockQty: null })) };
  const client = new Proxy({}, { get: (_t, k) => (k === "marketListingVariant" ? plenty : db[k]) });
  try {
    const promo = await quoteLib.loadPromo(promoCode);
    return (await quoteLib.quoteMarketCart(items, { buyerId, simulated: true, promo, now: new Date(), client })).sellable?.discounted.totalCents ?? 0;
  } catch { return 0; }
}

const start = (buyer, pairs, gw, over = {}) =>
  quiet(async () => lib.startMarketCheckout(
    { items: toItems(pairs), promoCode: null, expectedTotalCents: await shownTotal(toItems(pairs), buyer.id, over.promoCode), terms, buyer: { id: buyer.id, email: buyer.email }, by: { actor: { id: buyer.id, email: buyer.email }, ip: "1.2.3.4" }, userAgent: "test", ...over },
    { gateway: gw, automaticTax: false },
  ));
const variant = (id) => db.marketListingVariant.findUniqueOrThrow({ where: { id } });
const order = (id) => db.marketOrder.findUniqueOrThrow({ where: { id }, include: { subOrders: { include: { lines: true } }, payments: true, acceptances: true } });
const refused = (code) => (e) => e.code === code;

test("a checkout saves the order, holds the stock and matches what Stripe is asked for", { skip }, async () => {
  const [a, b, buyer, g] = [await shop(), await shop(), await user(), gateway()];
  const [v1, v2, v3] = [await a.listing(), await a.listing({ priceCents: 1999, shipping: 333 }), await b.listing({ priceCents: 777, shipping: 0, stockQty: null })];
  const { url: payUrl, orderId } = await start(buyer, [[v1, 1], [v3, 2], [v2, 1], [v1, 1]], g.gw);
  assert.match(payUrl, new RegExp("/market/checkout/return\\?order=" + orderId + "$"));
  const o = await order(orderId);
  // 2 x 5000 + 1999 + 2 x 777 = 13553 of goods. Two profiles for one seller are each charged once.
  assert.deepEqual([o.status, o.subtotalCents, o.shippingCents, o.totalCents, o.simulated, o.buyerTermsVersion], ["PENDING", 13553, 1333, 14886, true, 1]);
  assert.match(o.transferGroup, /^mkt_[0-9a-f]{32}$/);
  assert.equal(o.subOrders.length, 2);
  const subA = o.subOrders.find((s) => s.sellerId === a.seller.id);
  assert.deepEqual([subA.shippingCents, subA.shippingProfileSnapshot.map((p) => p.chargedCents).sort()], [1333, [1000, 333]]);
  assert.equal(subA.sellerNetCents, 11999 + 1333 - 1500 - 300);
  const [pay] = o.payments;
  assert.deepEqual([pay.kind, pay.attempt, pay.status, pay.amountCents], ["FULL", 1, "OPEN", 14886]);
  assert.ok(pay.stripeCheckoutSessionId.startsWith("cs_sim_"));
  assert.deepEqual([o.acceptances.length, o.acceptances[0].userId, o.acceptances[0].bodyHash], [1, buyer.id, terms.bodyHash]);
  assert.deepEqual([(await variant(v1)).reservedQty, (await variant(v2)).reservedQty, (await variant(v3)).reservedQty], [2, 1, 2]);

  const [sent] = g.sent;
  assert.equal(sent.lines.reduce((n, l) => n + l.unitAmountCents * l.quantity, 0), 14886);
  assert.deepEqual(sent.metadata, { marketOrderId: orderId, marketPaymentId: pay.id, userId: buyer.id });
  assert.deepEqual([sent.idempotencyKey, sent.customerEmail, sent.transferGroup, sent.collectShippingAddress], ["mkt-checkout-" + orderId, buyer.email, o.transferGroup, true]);
  assert.equal(sent.expiresAt * 1000, pay.expiresAt.getTime());
  const lineIds = o.subOrders.flatMap((s) => s.lines.map((l) => l.id)).sort();
  assert.deepEqual(sent.lines.map((l) => l.metadata.marketLineId).filter(Boolean).sort(), lineIds);
  assert.equal(sent.lines.filter((l) => l.metadata.marketShippingFor === subA.id).length, 2);
  const audits = await db.auditLog.findMany({ where: { resourceId: orderId } });
  assert.deepEqual(audits.map((x) => x.action).sort(), ["market.buyer_terms.accepted", "market.checkout.created"]);
  assert.ok(!JSON.stringify(audits.map((x) => x.metadata)).includes("@"));
});

test("the last unit, two carts at once: one wins and the other leaves nothing behind", { skip }, async () => {
  for (let round = 0; round < 5; round++) {
    const s = await shop();
    const [last, plenty] = [await s.listing({ stockQty: 1 }), await s.listing()];
    const buyers = [await user(), await user()];
    // Opposite orders, so a lock-ordering mistake would deadlock.
    const results = await Promise.allSettled([start(buyers[0], [[last, 1], [plenty, 1]], gateway().gw), start(buyers[1], [[plenty, 1], [last, 1]], gateway().gw)]);
    const lost = results.filter((r) => r.status === "rejected");
    assert.equal(lost.length, 1);
    assert.ok(["out_of_stock", "cart_changed"].includes(lost[0].reason.code), lost[0].reason.message);
    assert.equal(lost[0].reason.status, 409);
    assert.deepEqual([(await variant(last)).reservedQty, (await variant(plenty)).reservedQty], [1, 1]);
    assert.equal(await db.marketOrder.count({ where: { buyerId: { in: buyers.map((b) => b.id) } } }), 1);
  }
});

test("the reserve statement alone never oversells, and leaves other options untouched", { skip }, async () => {
  const s = await shop();
  const [v, other] = [await s.listing({ stockQty: 3 }), await s.listing({ stockQty: null })];
  const line = [{ variantId: v, quantity: 1 }];
  const got = await Promise.all(Array.from({ length: 12 }, () => stock.reserveVariantStock(db, line)));
  assert.equal(got.filter((r) => r === null).length, 3);
  assert.deepEqual([(await variant(v)).reservedQty, (await variant(other)).reservedQty], [3, 0]);
  assert.equal(await stock.consumeVariantStock(db, [{ variantId: v, quantity: 2 }]), null);
  assert.equal(await stock.releaseVariantStock(db, line), null);
  assert.equal(await stock.releaseVariantStock(db, line), v);
  const end = await variant(v);
  assert.deepEqual([end.stockQty, end.reservedQty], [1, 0]);
  await stock.reserveVariantStock(db, [{ variantId: other, quantity: 5 }]);
  assert.equal(await stock.consumeVariantStock(db, [{ variantId: other, quantity: 5 }]), null);
  assert.deepEqual([(await variant(other)).stockQty, (await variant(other)).reservedQty], [null, 0]);
});

test("release: open, expired, paid and unreachable at Stripe", { skip }, async () => {
  const s = await shop();
  const later = new Date(Date.now() + 40 * 60_000);
  for (const [state, status, held] of [["open", "EXPIRED", 0], ["expired", "EXPIRED", 0], ["paid", "PENDING", 1], ["unreachable", "PENDING", 1]]) {
    const [v, g] = [await s.listing(), gateway()];
    const { orderId } = await start(await user(), [[v, 1]], g.gw);
    const live = await g.gw.retrieveCheckoutSession((await order(orderId)).payments[0].stripeCheckoutSessionId);
    const gw = {
      ...g.gw,
      retrieveCheckoutSession: async (id) => {
        if (id !== live.id || state === "unreachable") throw new Error("down");
        return state === "paid" ? { ...live, status: "complete", paymentStatus: "paid" } : { ...live, status: state === "expired" ? "expired" : "open" };
      },
    };
    const report = await quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => gw, now: later, limit: 500 }));
    const o = await order(orderId);
    assert.deepEqual([o.status, (await variant(v)).reservedQty], [status, held], state);
    assert.equal(o.payments[0].status, held ? "OPEN" : "EXPIRED", state);
    assert.equal(report.left.find((l) => l.orderId === orderId)?.reason, { paid: "paid_not_finished", unreachable: "stripe_unreachable" }[state], state);
    // Don't leave it for the next round.
    await db.marketPayment.updateMany({ where: { orderId, status: "OPEN" }, data: { expiresAt: new Date(Date.now() + 9e9) } });
  }
});

test("a new checkout clears overdue ones first, so the last unit can be bought again", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing({ stockQty: 1 });
  const first = await start(await user(), [[v, 1]], g.gw);
  await db.marketPayment.updateMany({ where: { orderId: first.orderId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const second = await start(await user(), [[v, 1]], g.gw);
  assert.deepEqual([(await order(first.orderId)).status, (await order(second.orderId)).status, (await variant(v)).reservedQty], ["EXPIRED", "PENDING", 1]);
});

test("Stripe fails after the order is saved: it's canceled and the stock goes back", { skip }, async () => {
  const [s, buyer, g] = [await shop(), await user(), gateway()];
  const v = await s.listing();
  await assert.rejects(start(buyer, [[v, 2]], { ...g.gw, createCheckoutSession: async () => { throw new Error("sk_test_secretsecret"); } }), (e) => e.code === "stripe_failed" && e.status === 502 && !e.message.includes("sk_"));
  const o = await db.marketOrder.findFirstOrThrow({ where: { buyerId: buyer.id }, include: { payments: true, subOrders: true } });
  assert.deepEqual([o.status, o.payments[0].status, o.subOrders[0].status, (await variant(v)).reservedQty], ["CANCELED", "CANCELED", "CANCELED", 0]);
});

test("a missing checkout-hold rule stops everything before an order exists", { skip }, async () => {
  const [s, buyer] = [await shop(), await user()];
  const v = await s.listing();
  const key = "market.rules.reservationMinutes";
  const saved = await db.setting.findUniqueOrThrow({ where: { key } });
  await db.setting.delete({ where: { key } });
  try {
    await assert.rejects(start(buyer, [[v, 1]], gateway().gw), refused("rules_not_configured"));
  } finally {
    await db.setting.create({ data: { key, value: saved.value } });
  }
  assert.deepEqual([await db.marketOrder.count({ where: { buyerId: buyer.id } }), (await variant(v)).reservedQty], [0, 0]);
});

test("promo codes: 20% off with no shipping charge, shipping shared, and never down to nothing", { skip }, async () => {
  const [s, buyer, g] = [await shop(), await user(), gateway()];
  const [noShip, ship] = [await s.listing({ shipping: 0 }), await s.listing()];
  const twenty = await promo("PERCENTAGE", "20.00");
  const one = await order((await start(buyer, [[noShip, 1]], g.gw, { promoCode: " " + twenty.toLowerCase() })).orderId);
  assert.deepEqual([one.discountCents, one.totalCents, one.promoCode, one.subOrders[0].shippingDiscountCents], [1000, 4000, twenty, 0]);
  // Fixer Nation pays for it: the seller's figure doesn't move.
  assert.deepEqual([one.subOrders[0].sellerNetCents, one.subOrders[0].lines[0].commissionBlockedReason], [4250, "NO_RULE"]);
  assert.equal(g.sent[0].discount.amountCents, 1000);

  const two = await order((await start(buyer, [[ship, 1]], g.gw, { promoCode: twenty })).orderId);
  const [sub] = two.subOrders;
  assert.deepEqual([two.discountCents, sub.discountCents, sub.shippingDiscountCents, sub.lines[0].discountCents], [1200, 1200, 200, 1000]);

  await assert.rejects(start(buyer, [[ship, 1]], g.gw, { promoCode: await promo("FLAT", "60") }), refused("promo_unusable"));
  await assert.rejects(start(buyer, [[ship, 1]], g.gw, { promoCode: "NOPE" + rnd() }), refused("promo_invalid"));
});

test("sellers can't buy their own items, and stale terms are refused with nothing saved", { skip }, async () => {
  const [s, buyer] = [await shop(), await user()];
  const v = await s.listing();
  await assert.rejects(start(s.owner, [[v, 1]], gateway().gw), (e) => e.code === "cart_changed" && /own shop/.test(e.message));
  await assert.rejects(start(buyer, [[v, 1]], gateway().gw, { terms: { ...terms, bodyHash: "0".repeat(64) } }), refused("terms_changed"));
  await db.affiliateAssignment.create({ data: { userId: buyer.id, affiliateType: "AFFILIATE", assignedBy: "test", stripeConnectId: s.seller.stripeAccountId } });
  await assert.rejects(start(buyer, [[v, 1]], gateway().gw), /own shop/);
  assert.deepEqual([await db.marketOrder.count({ where: { buyerId: { in: [buyer.id, s.owner.id] } } }), (await variant(v)).reservedQty], [0, 0]);
});

test("what the browser gets has no fees, earnings, terms or stock counts", { skip }, async () => {
  const s = await shop();
  const [good, sold] = [await s.listing(), await s.listing({ stockQty: 0 })];
  const ctx = { buyerId: null, simulated: true, promo: null, now: new Date() };
  const q = quoteLib.publicQuote(await quoteLib.quoteMarketCart([{ variantId: good, quantity: 1 }], ctx));
  assert.deepEqual(q.totals, { subtotalCents: 5000, shipping: [{ sellerName: s.seller.displayName, cents: 1000 }], shippingCents: 1000, discountCents: 0, totalCents: 6000 });
  assert.doesNotMatch(JSON.stringify(q), /fee|net|terms|takeRate|stockQty|reserved|sellerId|stripe|acct_/i);
  const bad = quoteLib.publicQuote(await quoteLib.quoteMarketCart([{ variantId: good, quantity: 1 }, { variantId: sold, quantity: 1 }, { variantId: "nope", quantity: 1 }], ctx));
  assert.equal(bad.totals, null);
  assert.deepEqual(bad.lines.map((l) => l.problem === null), [true, false, false]);
});

// ---- the fix pass after review ----

const ago = (ms) => new Date(Date.now() - ms);
/** Makes an order's hold overdue, and long enough untouched that a page view will ask about it. */
const makeOverdue = (orderId) => db.marketPayment.updateMany({ where: { orderId }, data: { expiresAt: ago(3_600_000), updatedAt: ago(3_600_000) } });
/** Counts every question to Stripe. `down` makes them all fail. */
function watched(gw, { down = false } = {}) {
  const calls = [];
  const wrap = (name) => async (...a) => { calls.push(name); if (down) throw new Error("down"); return gw[name](...a); };
  return { calls, gw: { ...gw, retrieveCheckoutSession: wrap("retrieveCheckoutSession"), expireCheckoutSession: wrap("expireCheckoutSession") } };
}
/** The real quote route, against the real database. */
async function quoteRoute(gw, pairs, buyer = null) {
  const handler = loadServer("src/pages/api/market/cart/quote.ts", {
    ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => buyer && { user: buyer } },
    "@/lib/market/gateway": { getGateway: async () => gw }, "@/lib/market/gate": { requireCheckoutApi: async () => true },
    "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: true }), getClientIp: () => "1.2.3.4" },
  }).default;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await quiet(() => handler({ method: "POST", headers: {}, body: { items: toItems(pairs) } }, res));
  assert.equal(res.code, 200);
  return res.body;
}

test("tax code: the listing's own, then the subcategory's, then the parent's", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing();
  const { listingId, listing } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: v }, include: { listing: true } });
  const child = await db.marketCategory.create({ data: { slug: "c-" + rnd(), name: "Sub", parentId: listing.categoryId } });
  await db.marketListing.update({ where: { id: listingId }, data: { categoryId: child.id } });
  await start(await user(), [[v, 1]], g.gw);
  await db.marketCategory.update({ where: { id: child.id }, data: { taxCode: "txcd_11111111" } });
  await start(await user(), [[v, 1]], g.gw);
  await db.marketListing.update({ where: { id: listingId }, data: { taxCode: "txcd_22222222" } });
  await start(await user(), [[v, 1]], g.gw);
  assert.deepEqual(g.sent.map((i) => i.lines[0].taxCode), ["txcd_99999999", "txcd_11111111", "txcd_22222222"]);
});

test("a promo code can't be used before it starts", { skip }, async () => {
  const [s, buyer, g] = [await shop(), await user(), gateway()];
  const [v, code] = [await s.listing(), await promo("PERCENTAGE", "10")];
  await db.promoCode.update({ where: { code }, data: { validFrom: new Date(Date.now() + 60_000) } });
  await assert.rejects(start(buyer, [[v, 1]], g.gw, { promoCode: code }), (e) => e.code === "promo_invalid" && /invalid or has expired/.test(e.message));
  await db.promoCode.update({ where: { code }, data: { validFrom: ago(1000) } });
  await start(buyer, [[v, 1]], g.gw, { promoCode: code });
});

test("quote: an overdue hold stops an item looking sold out, but only once Stripe confirms it's closed", { skip }, async () => {
  const s = await shop();
  for (const down of [false, true]) {
    const [v, g] = [await s.listing({ stockQty: 1 }), gateway()];
    const { orderId } = await start(await user(), [[v, 1]], g.gw);
    const w = watched(g.gw, { down });
    // Somebody else's hold that still has time left: sold out, and Stripe isn't asked.
    assert.match((await quoteRoute(w.gw, [[v, 1]], await user())).lines[0].problem, /Sold out/);
    assert.equal(w.calls.length, 0);
    await makeOverdue(orderId);
    const q = await quoteRoute(w.gw, [[v, 1]]);
    assert.deepEqual([q.totals?.totalCents ?? null, (await order(orderId)).status, (await variant(v)).reservedQty], down ? [null, "PENDING", 1] : [6000, "EXPIRED", 0]);
    if (down) {
      assert.match(q.lines[0].problem, /Sold out/);
      // A second look within the minute doesn't ask Stripe again.
      const asked = w.calls.length;
      await quoteRoute(w.gw, [[v, 1]]);
      assert.equal(w.calls.length, asked);
      await db.marketPayment.updateMany({ where: { orderId }, data: { expiresAt: new Date(Date.now() + 9e9) } });
    }
  }
});

test("quote: one page view looks at three checkouts at most", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing({ stockQty: 5 });
  for (let i = 0; i < 5; i++) await start(await user(), [[v, 1]], g.gw);
  await db.marketPayment.updateMany({ where: { status: "OPEN", order: { subOrders: { some: { sellerId: s.seller.id } } } }, data: { expiresAt: ago(3_600_000), updatedAt: ago(3_600_000) } });
  const w = watched(g.gw);
  assert.ok((await quoteRoute(w.gw, [[v, 1]])).totals);
  assert.deepEqual([w.calls.filter((c) => c === "retrieveCheckoutSession").length, (await variant(v)).reservedQty], [3, 2]);
});

test("quote: a buyer who came back from the payment page isn't told their own item is sold out", { skip }, async () => {
  const [s, g, buyer] = [await shop(), gateway(), await user()];
  const v = await s.listing({ stockQty: 1 });
  const { orderId } = await start(buyer, [[v, 1]], g.gw);
  assert.equal((await quoteRoute(g.gw, [[v, 1]], buyer)).totals.totalCents, 6000);
  const o = await order(orderId);
  assert.equal((await g.gw.retrieveCheckoutSession(o.payments[0].stripeCheckoutSessionId)).status, "expired");
  assert.deepEqual([o.status, (await variant(v)).reservedQty], ["CANCELED", 0]);
});

test("the listing page frees an overdue hold too, because a sold out item can't be put in a cart", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing({ stockQty: 1 });
  const { listing } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: v }, include: { listing: true } });
  const { orderId } = await start(await user(), [[v, 1]], g.gw);
  const store = loadServer("src/lib/market/storefront.ts", {
    ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": {}, "@/lib/rate-limit": {}, "@/lib/market/gateway": { getGateway: async () => g.gw },
    "@/lib/market/flags": { isCheckoutEnabled: async () => true, isBookingEnabled: async () => false, isMarketEnabled: async () => true, marketEnv: () => ({}) },
  });
  const state = async () => { const r = await store.loadListing(listing.slug, true); return [r.listing.stock.state, r.cartOptions[0].stock.state]; };
  assert.deepEqual(await state(), ["out", "out"]);
  await makeOverdue(orderId);
  const after = await state();
  assert.ok(after.every((x) => x !== "out"), after.join());
});

test("one buyer has one open checkout: starting another closes the one before", { skip }, async () => {
  const [s, g, buyer] = [await shop(), gateway(), await user()];
  const [v, last] = [await s.listing({ stockQty: 200 }), await s.listing({ stockQty: 1 })];
  for (let i = 0; i < 6; i++) await start(buyer, [[v, 20], [last, 1]], g.gw);
  assert.deepEqual([(await variant(v)).reservedQty, (await variant(last)).reservedQty], [20, 1]);
  const orders = await db.marketOrder.findMany({ where: { buyerId: buyer.id }, include: { payments: true }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(orders.map((o) => o.status), [...Array(5).fill("CANCELED"), "PENDING"]);
  const sessions = await Promise.all(orders.map(async (o) => (await g.gw.retrieveCheckoutSession(o.payments[0].stripeCheckoutSessionId)).status));
  assert.deepEqual(sessions, [...Array(5).fill("expired"), "open"]);
});

test("an earlier checkout that turns out to be paid is left alone, and nothing new is started", { skip }, async () => {
  const [s, g, buyer] = [await shop(), gateway(), await user()];
  const v = await s.listing();
  const { orderId } = await start(buyer, [[v, 1]], g.gw);
  const gw = { ...g.gw, retrieveCheckoutSession: async (id) => ({ ...(await g.gw.retrieveCheckoutSession(id)), status: "complete", paymentStatus: "paid" }), expireCheckoutSession: async () => assert.fail("never close a paid one") };
  await assert.rejects(start(buyer, [[v, 1]], gw), (e) => e.code === "earlier_order_paid" && e.status === 409);
  const o = await order(orderId);
  assert.deepEqual([o.status, o.payments[0].status, (await variant(v)).reservedQty, await db.marketOrder.count({ where: { buyerId: buyer.id } })], ["PENDING", "OPEN", 1, 1]);
});

test("when Stripe won't close them, a buyer still can't have more than three open checkouts, even all at once", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing({ stockQty: 50 });
  const { gw } = watched(g.gw, { down: true });
  const one = await user();
  for (let i = 0; i < 3; i++) await start(one, [[v, 1]], gw);
  await assert.rejects(start(one, [[v, 1]], gw), (e) => e.code === "too_many_checkouts" && e.status === 409);
  const two = await user();
  await Promise.allSettled(Array.from({ length: 8 }, () => start(two, [[v, 1]], gw)));
  const open = await db.marketPayment.count({ where: { status: "OPEN", order: { buyerId: two.id } } });
  assert.ok(open <= 3, String(open));
  assert.equal((await variant(v)).reservedQty, 3 + open);
});

test("Stripe won't close a session we couldn't use: the stock stays held until the sweep closes it", { skip }, async () => {
  const [s, g, buyer] = [await shop(), gateway(), await user()];
  const v = await s.listing({ stockQty: 1 });
  const gw = { ...g.gw, createCheckoutSession: async (i) => ({ ...(await g.gw.createCheckoutSession(i)), url: null }), expireCheckoutSession: async () => { throw new Error("down"); } };
  await assert.rejects(start(buyer, [[v, 1]], gw), refused("stripe_failed"));
  const { id } = await db.marketOrder.findFirstOrThrow({ where: { buyerId: buyer.id } });
  const o = await order(id);
  assert.deepEqual([o.status, o.payments[0].status, (await variant(v)).reservedQty], ["PENDING", "OPEN", 1]);
  assert.equal((await g.gw.retrieveCheckoutSession(o.payments[0].stripeCheckoutSessionId)).status, "open");
  await makeOverdue(id);
  await quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => g.gw, limit: 500 }));
  assert.deepEqual([(await order(id)).status, (await variant(v)).reservedQty], ["EXPIRED", 0]);
  assert.equal((await g.gw.retrieveCheckoutSession(o.payments[0].stripeCheckoutSessionId)).status, "expired");
});

test("a seller saving a listing and buyers checking out never deadlock", { skip }, async () => {
  const s = await shop();
  const v = await s.listing({ stockQty: 500 });
  const { listing: l } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: v }, include: { listing: true } });
  const extra = [];
  for (const label of ["B", "C"]) extra.push((await db.marketListingVariant.create({ data: { listingId: l.id, label, stockQty: 500 } })).id);
  const { saveListing } = loadServer("src/lib/market/seller-listings.ts", stubs);
  const who = { ctx: { seller: { id: s.seller.id, isTest: false }, userId: s.owner.id, email: "x@example.test" }, ip: null };
  // Backwards, and every third save also tries to remove the first option.
  const ids = [v, ...extra].sort().reverse();
  const save = (n) => saveListing(who, l.id, {
    type: l.type, title: l.title, description: l.description, categoryId: l.categoryId, priceCents: l.priceCents, handlingDays: l.handlingDays, shippingProfileId: l.shippingProfileId, media: [], service: null, taxCode: null,
    variants: (n % 3 === 2 ? ids.slice(0, 2) : ids).map((id, i) => ({ id, label: "L" + i, sku: null, priceCents: null, stockQty: 500, active: true })),
  });
  // One order that stays, so the removals above are always refused.
  await start(await user(), ids.map((id) => [id, 1]), gateway().gw);
  const buyers = await Promise.all(Array.from({ length: 30 }, user));
  const results = await Promise.allSettled([
    ...buyers.map((b, i) => start(b, (i % 2 ? ids : [...ids].reverse()).map((id) => [id, 1]), gateway().gw)),
    ...Array.from({ length: 18 }, (_, n) => save(n)),
  ]);
  const bad = results.filter((r) => r.status === "rejected" && r.reason.code !== "variant_reserved");
  assert.deepEqual(bad.map((r) => r.reason.message), []);
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await variant(id)).reservedQty)), [31, 31, 31]);
});

test("a total that isn't what the buyer saw stops the checkout with nothing saved", { skip }, async () => {
  const [s, g, buyer] = [await shop(), gateway(), await user()];
  const v = await s.listing({ priceCents: 1000 });
  const shown = await shownTotal(toItems([[v, 1]]), buyer.id);
  await db.marketListing.update({ where: { id: (await variant(v)).listingId }, data: { priceCents: 9000 } });
  await assert.rejects(start(buyer, [[v, 1]], g.gw, { expectedTotalCents: shown }), (e) => e.code === "price_changed" && e.status === 409);
  assert.deepEqual([await db.marketOrder.count({ where: { buyerId: buyer.id } }), (await variant(v)).reservedQty, g.sent.length], [0, 0, 0]);
  assert.equal((await order((await start(buyer, [[v, 1]], g.gw, { expectedTotalCents: 10000 })).orderId)).totalCents, 10000);
});

test("a one-use code: three checkouts at once, one gets it, and it's free again once that one closes", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const [v, code] = [await s.listing(), await promo("PERCENTAGE", "10")];
  await db.promoCode.update({ where: { code }, data: { maxUses: 1 } });
  // Different items, so only the code itself can make them take turns.
  const items = [v, await s.listing(), await s.listing()];
  const tries = await Promise.allSettled((await Promise.all([user(), user(), user()])).map((b, i) => start(b, [[items[i], 1]], g.gw, { promoCode: code })));
  const won = tries.filter((r) => r.status === "fulfilled");
  assert.equal(won.length, 1);
  for (const r of tries) if (r.status === "rejected") assert.deepEqual([r.reason.code, r.reason.status, r.reason.message], ["promo_used_up", 409, "That code has been used up. Remove it to go on."]);
  assert.equal((await Promise.all(items.map(variant))).reduce((n, x) => n + x.reservedQty, 0), 1);

  const { orderId } = won[0].value;
  await makeOverdue(orderId);
  await quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => g.gw, limit: 500 }));
  assert.equal((await order(orderId)).status, "EXPIRED");
  // The buyer who gets it next can start over with it, because their own earlier checkout is closed first.
  const next = await user();
  await start(next, [[v, 1]], g.gw, { promoCode: code });
  await start(next, [[v, 1]], g.gw, { promoCode: code });
  await assert.rejects(start(await user(), [[v, 1]], g.gw, { promoCode: code }), refused("promo_used_up"));
  // Paid uses and open ones are added up.
  await db.promoCode.update({ where: { code }, data: { maxUses: 3, usedCount: 1 } });
  await start(await user(), [[v, 1]], g.gw, { promoCode: code });
  await assert.rejects(start(await user(), [[v, 1]], g.gw, { promoCode: code }), refused("promo_used_up"));
});

test("forty mixed carts at once: nothing is oversold and what's held matches the orders", { skip }, async () => {
  const [a, b] = [await shop(), await shop()];
  const vs = [await a.listing({ stockQty: 7 }), await a.listing({ stockQty: 11 }), await b.listing({ stockQty: 9 }), await b.listing({ stockQty: null })];
  const buyers = await Promise.all(Array.from({ length: 40 }, user));
  const results = await Promise.allSettled(buyers.map((u, i) => start(u, [...vs.slice(i % 4), ...vs.slice(0, i % 4)].slice(0, 2 + (i % 3)).map((v, j) => [v, 1 + ((i + j) % 2)]), gateway().gw)));
  assert.ok(results.some((r) => r.status === "fulfilled"));
  for (const r of results) if (r.status === "rejected") assert.ok(["out_of_stock", "cart_changed"].includes(r.reason.code), r.reason.message);
  for (const id of vs) {
    const { stockQty, reservedQty } = await variant(id);
    const held = (await db.marketOrderLine.aggregate({ _sum: { quantity: true }, where: { variantId: id, subOrder: { order: { status: "PENDING" } } } }))._sum.quantity ?? 0;
    assert.equal(reservedQty, held);
    if (stockQty !== null) assert.ok(reservedQty <= stockQty);
  }
});

test("four sweeps at once give each hold back once", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing({ stockQty: 10 });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await start(await user(), [[v, 2]], g.gw)).orderId);
  for (const id of ids) await makeOverdue(id);
  await quiet(() => Promise.all(Array.from({ length: 4 }, () => lib.releaseExpiredReservations({ loadGateway: async () => g.gw, limit: 500 }))));
  assert.equal((await variant(v)).reservedQty, 0);
  assert.equal(await db.auditLog.count({ where: { action: "market.reservation.released", resourceId: { in: ids } } }), 5);
});

test("production: draft terms, test sellers and simulated sellers can't be bought from", { skip }, async () => {
  const [s, buyer] = [await shop(), await user()];
  const v = await s.listing();
  const saved = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  try {
    await assert.rejects(start(buyer, [[v, 1]], gateway().gw), refused("terms_unavailable"));
    await db.seller.update({ where: { id: s.seller.id }, data: { isTest: true } });
    await assert.rejects(start(buyer, [[v, 1]], gateway().gw), refused("cart_changed"));
  } finally {
    if (saved === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved;
  }
  await db.seller.update({ where: { id: s.seller.id }, data: { isTest: false } });
  await assert.rejects(start(buyer, [[v, 1]], { ...gateway().gw, kind: "live" }), refused("cart_changed"));
  assert.equal(await db.marketOrder.count({ where: { buyerId: buyer.id } }), 0);
});

test("terms: the product's rate wins, and a seller who funds discounts pays for them", { skip }, async () => {
  const [s, g] = [await shop(), gateway()];
  const v = await s.listing();
  const { listing: l } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: v }, include: { listing: true } });
  const term = (data) => db.commercialTerms.create({ data: { version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", ...data } });
  await term({ scope: "CATEGORY", scopeRef: l.categoryId, takeRateBps: 1000 });
  await term({ scope: "SELLER", scopeRef: s.seller.id, takeRateBps: 2000, memberDiscountFundedBy: "SELLER", fixedFeeCents: 30 });
  await term({ scope: "PRODUCT", scopeRef: l.id, takeRateBps: 500 });
  const [sub] = (await order((await start(await user(), [[v, 1]], g.gw, { promoCode: await promo("FLAT", "5.00") })).orderId)).subOrders;
  assert.deepEqual([sub.platformFeeCents, sub.fixedFeeCents, sub.sellerNetCents], [250, 30, 6000 - 250 - 30 - 500]);
});

test("the database refuses to change what was sold, and still lets the rest move", { skip }, async (t) => {
  if ((await db.$queryRaw`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'MarketOrderLine_immutable'`).length === 0) return t.skip("the market triggers aren't in this database");
  const s = await shop();
  const [v, other] = [await s.listing(), await variant(await s.listing())];
  const { orderId } = await start(await user(), [[v, 1]], gateway().gw);
  const [sub] = (await order(orderId)).subOrders;
  const change = (data) => db.marketOrderLine.update({ where: { id: sub.lines[0].id }, data });
  const locked = {
    termsSnapshot: { a: 1 }, termsHash: "x", unitPriceCents: 1, grossCents: 1, platformFeeCents: 1, fixedFeeShareCents: 1, quantity: 2,
    listingId: other.listingId, variantId: other.id, titleSnapshot: "Something else", skuSnapshot: "SKU", type: "SERVICE",
  };
  for (const [key, value] of Object.entries(locked)) await assert.rejects(change({ [key]: value }), /cannot change/, key);
  await change({ taxCents: 5, processingFeeCents: 3, discountCents: 2, refundedCents: 1, commissionCents: 1 });
  await assert.rejects(db.marketSubOrder.update({ where: { id: sub.id }, data: { shippingProfileSnapshot: [] } }), /cannot change/);
  await db.marketSubOrder.update({ where: { id: sub.id }, data: { taxCents: 5 } });
  await assert.rejects(db.marketPayment.create({ data: { orderId, kind: "FULL", attempt: 2, amountCents: 1, totalCents: 1, expiresAt: new Date() } }), /Unique/);
});
