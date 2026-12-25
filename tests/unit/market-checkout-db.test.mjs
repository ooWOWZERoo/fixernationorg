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

let db, lib, stock, docs, quoteLib, createSimulatedGateway;
const rnd = () => randomBytes(6).toString("hex");
const BODY = "DRAFT, not counsel reviewed.\n\nTest terms.";
const HASH = createHash("sha256").update(BODY).digest("hex");
let terms;

before(async () => {
  if (skip) return;
  const { PrismaClient } = await import("@prisma/client");
  db = new PrismaClient({ datasourceUrl: url });
  const stubs = { "@/lib/db": { db } };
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

async function quiet(fn) {
  const real = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = real; }
}

const start = (buyer, items, gw, over = {}) =>
  quiet(() => lib.startMarketCheckout(
    { items: items.map(([variantId, quantity]) => ({ variantId, quantity })), promoCode: null, terms, buyer: { id: buyer.id, email: buyer.email }, by: { actor: { id: buyer.id, email: buyer.email }, ip: "1.2.3.4" }, userAgent: "test", ...over },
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
