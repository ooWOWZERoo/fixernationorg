// Seller scorecards and overdue orders (SP-M5g) against a real, throwaway Postgres and the simulated Stripe. See _market-db.mjs for how to run it.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, api, audits, base, buyer, by, checkLedger, db, fulfil, paid, prepare, quiet, rnd, shop, site, skip, stripe, superAdmin, user } from "./_market-money.mjs";

const HOUR = 3_600_000;
const NOW = new Date("2027-03-15T15:00:00Z");
const START = new Date("2026-12-15T00:00:00Z");
const END = new Date("2027-03-15T00:00:00Z");
const POLICY = { "scorecard.metrics": "DEFECT_RATE,LATE_SHIPMENT,RESPONSE_TIME,CANCELLATION,RATING", "scorecard.minOrders": "3", "scorecard.defectTargetBps": "100" };
const PREFIX = "market.policy.";
let lib, sweepLib, s;
/** The sweep only runs while the marketplace is on. */
let marketOn = true;

const policy = async (values) => {
  await db.setting.deleteMany({ where: { key: { startsWith: PREFIX } } });
  for (const [k, value] of Object.entries(values)) await db.setting.upsert({ where: { key: PREFIX + k }, create: { key: PREFIX + k, value }, update: { value } });
};
const clean = () => db.setting.deleteMany({ where: { key: { startsWith: PREFIX } } });

before(async () => {
  await prepare();
  if (skip) return;
  lib = loadServer("src/lib/market/scorecard.ts", base);
  sweepLib = loadServer("src/lib/market/scorecard-sweep.ts", { ...base, "@/lib/market/flags": { ...base["@/lib/market/flags"], isMarketEnabled: async () => marketOn } });
});
beforeEach(async () => {
  if (skip) return;
  await clean();
  marketOn = true;
  s = stripe();
  site.gw = s.gw;
  site.session = null;
  mails.length = 0;
  // The sweep looks at every order. Ones other tests left unshipped have no handling time here, so they're never late.
  await db.marketSubOrder.updateMany({ where: { status: { in: ["PAID", "ACCEPTED"] }, trackingNumber: null }, data: { handlingDays: null } });
});
after(async () => { if (!skip) await clean(); await disconnect(); });

/** A seller on UTC time with one listing, so the numbers in these tests don't depend on a clock change. */
async function seller(over = {}) {
  const sh = await shop();
  await db.seller.update({ where: { id: sh.seller.id }, data: { timezone: "UTC", ...over } });
  const variantId = await sh.listing();
  const { listingId } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: variantId } });
  return { ...sh, listingId, seller: { ...sh.seller, timezone: "UTC" } };
}

/** A paid part of an order, written straight into the tables. `lines` is how many lines it has. */
async function sale(sh, o = {}) {
  const { paidAt = new Date("2027-02-01T12:00:00Z"), simulated = false, status = "DELIVERED", handlingDays = 2, shippedAt = new Date(paidAt.getTime() + DAY), trackingNumber = null, canceledBy = null, lines = 1, type = "GOODS_PHYSICAL", gross = 5000 } = o;
  const shipped = shippedAt !== null && !["PAID", "ACCEPTED", "CANCELED"].includes(status);
  const order = await db.marketOrder.create({
    data: { buyerId: buyer.id, status: "PAID", subtotalCents: gross * lines, shippingCents: 0, totalCents: gross * lines, transferGroup: "tg_" + rnd(), simulated, paidAt, expiresAt: new Date(paidAt.getTime() + DAY) },
  });
  const sub = await db.marketSubOrder.create({
    data: {
      orderId: order.id, sellerId: sh.seller.id, status, itemsCents: gross * lines, shippingCents: 0, platformFeeCents: 0, sellerNetCents: gross * lines, handlingDays,
      shippedAt: shipped ? shippedAt : null, carrier: shipped || trackingNumber ? "UPS" : null, trackingNumber: trackingNumber ?? (shipped ? "TRK" + rnd().toUpperCase() : null),
      canceledBy, canceledAt: canceledBy ? paidAt : null,
      lines: { create: Array.from({ length: lines }, () => ({ listingId: sh.listingId, titleSnapshot: "Item " + rnd(), type, quantity: 1, unitPriceCents: gross, grossCents: gross, platformFeeCents: 0, termsSnapshot: {}, termsHash: "x" })) },
    },
    include: { lines: { orderBy: { id: "asc" } } },
  });
  return { orderId: order.id, sub: sub.id, lines: sub.lines.map((l) => l.id), sellerId: sh.seller.id };
}

const openCase = (sh, x, o = {}) =>
  db.marketCase.create({
    data: {
      orderId: x.orderId, subOrderId: x.sub, lineId: x.lines[0], buyerId: buyer.id, sellerId: sh.seller.id, kind: "NOT_AS_DESCRIBED", status: "RESOLVED", quantity: 1, buyerStatement: "It was not what the listing showed.", requestedCents: 1000,
      policySnapshot: {}, outcome: "REFUND_FULL", resolvedAt: new Date(), createdAt: new Date("2027-02-10T10:00:00Z"), ...o,
    },
  });
const dispute = (x, o = {}) =>
  db.marketChargeback.create({
    data: {
      id: "cb_" + rnd(), stripeDisputeId: "dp_" + rnd(), stripeChargeId: "ch_" + rnd(), orderId: x.orderId, amountCents: 5000, reason: "product_not_received", stripeStatus: "lost", isInquiry: false, refundable: false,
      policySnapshot: {}, syncedAt: new Date(), allocations: { create: [{ subOrderId: x.sub, amountCents: 5000, sellerShareCents: 5000, setBy: "test" }] }, ...o,
    },
  });
const compute = (sh, extra) => lib.computeScorecard(sh.seller, NOW, extra);

test("the migration made the tables, the unique period and the restricting keys it promised", { skip }, async () => {
  const idx = (await db.$queryRaw`SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('MarketSellerScorecard','MarketOverdueWarning')`);
  const names = idx.map((r) => r.indexname);
  for (const n of ["MarketSellerScorecard_sellerId_periodStart_periodEnd_key", "MarketSellerScorecard_periodEnd_idx", "MarketOverdueWarning_subOrderId_key", "MarketOverdueWarning_cancelAfter_idx"]) assert.ok(names.includes(n), n);
  assert.match(idx.find((r) => r.indexname === "MarketSellerScorecard_sellerId_periodStart_periodEnd_key").indexdef, /UNIQUE.*"sellerId", "periodStart", "periodEnd"/);
  const fks = await db.$queryRaw`SELECT conname, confdeltype FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('"MarketSellerScorecard"'::regclass, '"MarketOverdueWarning"'::regclass)`;
  assert.equal(fks.length, 2);
  assert.ok(fks.every((f) => f.confdeltype === "r"), "every foreign key restricts");
  const cols = await db.$queryRaw`SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'MarketSellerScorecard'`;
  assert.deepEqual(cols.filter((c) => c.is_nullable === "YES"), []);
});

test("every number on a card is worked out from the records: defects once per line, late shipments, cancellations, response time, period edges and test orders", { skip }, async () => {
  const sh = await seller();
  // 12 paid parts in the period. Part B has two lines; a lost dispute marks both, and a case marks the first.
  const a = await sale(sh);
  const b = await sale(sh, { lines: 2 });
  const c = await sale(sh);
  const d = await sale(sh);
  const e = await sale(sh);
  const f = await sale(sh);
  const g = await sale(sh, { shippedAt: new Date("2027-02-04T12:00:01Z") });
  const h = await sale(sh, { status: "CANCELED", canceledBy: sh.owner.id, shippedAt: null });
  await sale(sh, { status: "CANCELED", canceledBy: "system:market", shippedAt: null });
  await sale(sh, { status: "PAID", shippedAt: null });
  await sale(sh, { paidAt: START });
  await sale(sh, { paidAt: new Date(END.getTime() - 1) });
  // Outside the period: the moment before it starts, the moment it ends, and a test order.
  await sale(sh, { paidAt: new Date(START.getTime() - 1), lines: 3 });
  await sale(sh, { paidAt: END, lines: 3 });
  await sale(sh, { simulated: true, lines: 3 });

  const resolved = await openCase(sh, b, { createdAt: new Date("2027-02-10T10:00:00Z") });
  await db.marketCaseMessage.create({ data: { caseId: resolved.id, authorRole: "BUYER", body: "Where is it?", authorUserId: buyer.id, createdAt: new Date("2027-02-10T10:30:00Z") } });
  await db.marketCaseMessage.create({ data: { caseId: resolved.id, authorRole: "SELLER", body: "Looking now", authorUserId: sh.owner.id, createdAt: new Date("2027-02-10T15:00:00Z") } });
  await openCase(sh, c, { outcome: "NO_REFUND", sellerRespondedAt: new Date("2027-02-10T12:00:00Z") });
  await openCase(sh, d, { status: "WITHDRAWN", outcome: null });
  await dispute(b);
  await dispute(e, { reason: "fraudulent" });
  await dispute(f, { stripeStatus: "won" });
  await dispute(a, { stripeStatus: "lost", lostAt: new Date(), lateWinAt: new Date() });

  const { period, card } = await compute(sh);
  assert.deepEqual([period.start.toISOString(), period.end.toISOString()], [START.toISOString(), END.toISOString()]);
  assert.equal(card.ordersCounted, 12);
  const m = card.metrics;
  // Lines on parts that went ahead: 12 parts, one with two lines, minus the two canceled = 11.
  assert.deepEqual([m.DEFECT_RATE.numerator, m.DEFECT_RATE.denominator, m.DEFECT_RATE.bps], [2, 11, 1818], "the case and the dispute on part B's first line count once, and the dispute marks its second line too");
  const kinds = m.DEFECT_RATE.records.items.map((r) => r.kind + ":" + r.id);
  assert.deepEqual(kinds.filter((x) => x.startsWith("case:")), ["case:" + resolved.id]);
  assert.equal(m.DEFECT_RATE.records.items.filter((r) => r.kind === "order").length, 1);
  assert.deepEqual([m.LATE_SHIPMENT.numerator, m.LATE_SHIPMENT.denominator], [1, 9], "shipped with a promise: A to G, K and N, and only G was after its handling time");
  assert.deepEqual(m.LATE_SHIPMENT.records.items.map((r) => r.id), [g.sub]);
  assert.deepEqual([m.CANCELLATION.numerator, m.CANCELLATION.denominator, m.CANCELLATION.bps], [1, 12, 833], "our own cleanup of an unpaid order isn't the seller canceling");
  assert.deepEqual(m.CANCELLATION.records.items.map((r) => r.id), [h.sub]);
  assert.deepEqual([m.RESPONSE_TIME.medianMinutes, m.RESPONSE_TIME.answered, m.RESPONSE_TIME.opened], [210, 2, 3], "the middle of 5 hours and 2 hours; the withdrawn case never had a reply");
  assert.deepEqual(m.RATING, { available: true, averageHundredths: null, count: 0 }, "no reviews, so no average");
  assert.equal(card.simulatedOnly, false);
});

const review = (sh, x, o = {}) =>
  db.marketReview.create({
    data: {
      orderLineId: x.lines[0], listingId: sh.listingId, sellerId: sh.seller.id, authorUserId: buyer.id, authorLabel: "Buyer T.", rating: 5, body: "It does what the listing says.", status: "PUBLISHED",
      windowDays: 90, premoderated: false, createdAt: new Date("2027-02-10T10:00:00Z"), ...o,
    },
  });

test("the rating is the average of the shop's own published reviews from the period, without test orders", { skip }, async () => {
  const [sh, other] = [await seller(), await seller()];
  const add = async (o, s = sh) => review(s, await sale(s, { simulated: o.simulated ?? false }), o);
  const JAN = new Date("2027-01-05T00:00:00Z");
  const OLD = new Date(START.getTime() - 1);
  await add({ rating: 5 });
  await add({ rating: 4 });
  await add({ rating: 4, createdAt: START });
  // Approved in the period, though it was written before it.
  await add({ rating: 1, createdAt: OLD, moderatedAt: JAN, moderatedBy: "a", premoderated: true });
  // None of these count.
  await add({ rating: 1, status: "PENDING" });
  await add({ rating: 1, status: "REJECTED", moderationCode: "UNRELATED", moderatedAt: JAN, moderatedBy: "a" });
  await add({ rating: 1, status: "REMOVED", moderationCode: "UNRELATED", moderatedAt: JAN, moderatedBy: "a" });
  await add({ rating: 1, createdAt: OLD });
  await add({ rating: 1, createdAt: END });
  await add({ rating: 1, moderatedAt: END, moderatedBy: "a", premoderated: true });
  await add({ rating: 1, simulated: true });
  await add({ rating: 1 }, other);
  const { card } = await compute(sh);
  assert.deepEqual(card.metrics.RATING, { available: true, averageHundredths: 350, count: 4 });
});

test("test reviews count only when every order in the period was a test order, and the page shows the rating or that there isn't enough yet", { skip }, async () => {
  const page = loadServer("src/components/market/ScorecardView.tsx", base);
  const html = async (id, audience) => renderToStaticMarkup(React.createElement(page.ScorecardView, { data: JSON.parse(JSON.stringify(await lib.loadSellerCard(id))), audience }));
  const sh = await seller();
  await review(sh, await sale(sh, { simulated: true }), { rating: 3, simulated: true });
  await review(sh, await sale(sh, { simulated: true }), { rating: 4, simulated: true });
  const first = await compute(sh);
  assert.deepEqual([first.card.simulatedOnly, first.card.metrics.RATING], [true, { available: true, averageHundredths: 350, count: 2 }]);

  await policy(POLICY);
  await lib.saveScorecard(sh.seller.id, first.period, first.card, new Date());
  const few = await html(sh.seller.id, "seller");
  assert.match(few, /Not enough orders yet/);
  assert.doesNotMatch(few, /3\.50|review/i, "under the minimum the rating isn't sent");
  await policy({ ...POLICY, "scorecard.minOrders": "2" });
  const shown = await html(sh.seller.id, "seller");
  assert.match(shown, /3\.50 out of 5/);
  assert.match(shown, /From 2 reviews, /);
  assert.ok(shown.includes("/account/seller/reviews?sellerId=" + sh.seller.id));

  // One real order, and the test reviews no longer count.
  await sale(sh);
  const real = await compute(sh);
  assert.deepEqual([real.card.simulatedOnly, real.card.metrics.RATING], [false, { available: true, averageHundredths: null, count: 0 }]);
  await policy({ ...POLICY, "scorecard.minOrders": "1" });
  await lib.saveScorecard(sh.seller.id, real.period, real.card, new Date());
  const none = await html(sh.seller.id, "seller");
  assert.match(none, /No reviews published, /);
  assert.doesNotMatch(none, /out of 5|Not available yet/);
});

test("a seller whose every order was a test order is counted on those and badged", { skip }, async () => {
  const sh = await seller();
  const x = await sale(sh, { simulated: true });
  await sale(sh, { simulated: true });
  await openCase(sh, x);
  const { card } = await compute(sh);
  assert.deepEqual([card.ordersCounted, card.simulatedOnly, card.metrics.DEFECT_RATE.numerator, card.metrics.DEFECT_RATE.denominator], [2, true, 1, 2]);
  const none = await seller();
  const empty = (await compute(none)).card;
  assert.deepEqual([empty.ordersCounted, empty.simulatedOnly, empty.metrics.DEFECT_RATE.bps, empty.metrics.RESPONSE_TIME.medianMinutes], [0, false, null, null]);
});

test("a booking the seller canceled is a seller cancellation, and one the buyer canceled isn't", { skip }, async () => {
  const sh = await seller();
  const [bySeller, byBuyer] = [await sale(sh, { type: "SERVICE", status: "CANCELED", canceledBy: sh.owner.id }), await sale(sh, { type: "SERVICE", status: "CANCELED", canceledBy: buyer.id })];
  await sale(sh, { type: "SERVICE", status: "COMPLETED", shippedAt: null });
  for (const [x, status] of [[bySeller, "CANCELED_BY_SELLER"], [byBuyer, "CANCELED_BY_BUYER"]]) {
    await db.booking.create({
      data: { orderLineId: x.lines[0], listingId: sh.listingId, sellerId: sh.seller.id, buyerId: buyer.id, status, startAt: new Date("2027-02-20T15:00:00Z"), endAt: new Date("2027-02-20T16:00:00Z"), timezone: "UTC", serviceAddress: {}, priceCents: 5000, depositCents: 1000, balanceCents: 4000, cancelFreeHours: 24 },
    });
  }
  const m = (await compute(sh)).card.metrics;
  assert.deepEqual([m.CANCELLATION.numerator, m.CANCELLATION.denominator], [1, 3]);
  assert.deepEqual(m.CANCELLATION.records.items.map((r) => r.id), [bySeller.sub]);
  assert.deepEqual([m.LATE_SHIPMENT.numerator, m.LATE_SHIPMENT.denominator], [0, 0], "a booking has no shipping");
});

test("computing a period again replaces its row, and eight runs at once leave one row", { skip }, async () => {
  const sh = await seller();
  await sale(sh);
  const { period, card } = await compute(sh);
  await Promise.all(Array.from({ length: 8 }, () => lib.saveScorecard(sh.seller.id, period, card, new Date())));
  const rows = await db.marketSellerScorecard.findMany({ where: { sellerId: sh.seller.id } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ordersCounted, 1);
  await sale(sh);
  const later = new Date(Date.now() + 5000);
  const again = await compute(sh);
  await Promise.all([lib.saveScorecard(sh.seller.id, again.period, again.card, later), lib.saveScorecard(sh.seller.id, again.period, again.card, later)]);
  const after = await db.marketSellerScorecard.findMany({ where: { sellerId: sh.seller.id } });
  assert.deepEqual([after.length, after[0].ordersCounted, after[0].id], [1, 2, rows[0].id]);
  // The source records stay the truth: nothing about the orders changed.
  assert.equal(await db.marketSubOrder.count({ where: { sellerId: sh.seller.id } }), 2);
  // Another period for the same seller is a row of its own.
  const next = { start: new Date(period.start.getTime() + DAY), end: new Date(period.end.getTime() + DAY) };
  await lib.saveScorecard(sh.seller.id, next, card, new Date());
  assert.equal(await db.marketSellerScorecard.count({ where: { sellerId: sh.seller.id } }), 2);
});

test("nothing is worked out while any of the three scorecard values is unset, and a run then only covers sellers who have started", { skip }, async () => {
  const live = await seller();
  const draft = await seller({ status: "DRAFT" });
  await sale(live);
  for (const missing of Object.keys(POLICY)) {
    await policy(Object.fromEntries(Object.entries(POLICY).filter(([k]) => k !== missing)));
    assert.equal(await lib.loadScorecardPolicy(), null, missing);
    assert.deepEqual(await lib.runScorecards({ now: NOW }), { off: true, computed: 0, failed: 0, more: false }, missing);
  }
  assert.equal(await db.marketSellerScorecard.count({ where: { sellerId: { in: [live.seller.id, draft.seller.id] } } }), 0);
  await policy(POLICY);
  const report = await lib.runScorecards({ now: NOW });
  assert.equal(report.off, false);
  assert.ok(report.computed >= 1 && report.failed === 0);
  assert.equal(await db.marketSellerScorecard.count({ where: { sellerId: live.seller.id } }), 1);
  assert.equal(await db.marketSellerScorecard.count({ where: { sellerId: draft.seller.id } }), 0);
  assert.equal((await db.auditLog.count({ where: { action: "market.scorecard.run", actorEmail: "system:market" } })) >= 1, true);
  // Running it again the same day is the same row.
  await lib.runScorecards({ now: new Date(NOW.getTime() + 3 * HOUR) });
  assert.equal(await db.marketSellerScorecard.count({ where: { sellerId: live.seller.id } }), 1);
  // A value that is set but unusable counts as unset.
  await db.setting.update({ where: { key: PREFIX + "scorecard.minOrders" }, data: { value: "0" } });
  assert.equal(await lib.loadScorecardPolicy(), null);
});

test("a run that runs out of time is carried on by the next one, and the sellers who waited longest go first", { skip }, async () => {
  await policy(POLICY);
  const now = new Date("2027-06-10T15:00:00Z");
  const period = { periodStart: new Date("2027-03-12T00:00:00Z"), periodEnd: new Date("2027-06-10T00:00:00Z") };
  const card = (sellerId, computedAt) => ({ sellerId, ...period, ordersCounted: 0, metrics: {}, computedAt });
  // Everyone the other tests made is done for today, so what's left is ours.
  const others = await db.seller.findMany({ where: { status: { not: "DRAFT" } }, select: { id: true, timezone: true } });
  await db.marketSellerScorecard.createMany({ data: others.map((x) => card(x.id, now)) });
  const tag = "run-" + rnd();
  const names = Array.from({ length: 131 }, (_, i) => tag + "-" + String(i).padStart(3, "0"));
  await db.user.createMany({ data: names.map((id) => ({ id, email: id + "@example.test" })) });
  await db.seller.createMany({ data: names.map((id) => ({ id, ownerUserId: id, displayName: tag, slug: id, status: "ACTIVE", createdByAdminId: "test", timezone: "UTC" })) });
  // The first 31 by id have a card from yesterday. The other 100 never had one, so they go first.
  const yesterday = new Date("2027-06-09T23:59:00Z");
  const ours = (await db.seller.findMany({ where: { displayName: tag }, orderBy: { id: "asc" }, select: { id: true } })).map((x) => x.id);
  await db.marketSellerScorecard.createMany({ data: ours.slice(0, 31).map((id) => ({ ...card(id, yesterday), periodStart: new Date("2027-03-11T00:00:00Z"), periodEnd: new Date("2027-06-09T00:00:00Z") })) });
  const done = async () => (await db.marketSellerScorecard.findMany({ where: { sellerId: { in: ours }, periodEnd: period.periodEnd }, orderBy: { sellerId: "asc" }, select: { sellerId: true } })).map((x) => x.sellerId);
  try {
    assert.deepEqual(await lib.runScorecards({ now, budgetMs: 0 }), { off: false, computed: 100, failed: 0, more: true });
    assert.deepEqual(await done(), ours.slice(31));
    assert.deepEqual(await lib.runScorecards({ now: new Date(now.getTime() + HOUR), budgetMs: 0 }), { off: false, computed: 31, failed: 0, more: false });
    assert.deepEqual(await done(), ours);
    assert.deepEqual(await lib.runScorecards({ now, budgetMs: 0 }), { off: false, computed: 0, failed: 0, more: false }, "everyone is done for today");
    // An admin who presses "Run now" after that gets them all worked out again, the oldest first.
    const again = await lib.runScorecards({ now: new Date(now.getTime() + 2 * HOUR), budgetMs: 0, by: by() });
    assert.deepEqual([again.computed, again.more], [100, true]);
  } finally {
    await db.marketSellerScorecard.deleteMany({ where: { OR: [{ sellerId: { in: ours } }, { periodEnd: { gt: new Date("2027-06-01T00:00:00Z") } }] } });
    await db.seller.deleteMany({ where: { id: { in: ours } } });
    await db.user.deleteMany({ where: { id: { in: names } } });
  }
});

test("below the minimum a seller's own card holds no numbers at all, and exactly at it the numbers show", { skip }, async () => {
  const sh = await seller();
  for (let i = 0; i < 3; i++) await openCase(sh, await sale(sh), { createdAt: new Date("2027-02-10T10:00:00Z") });
  await policy({ ...POLICY, "scorecard.minOrders": "4" });
  await lib.runScorecards({ now: NOW });
  const few = await lib.loadSellerCard(sh.seller.id);
  assert.deepEqual([few.state, few.card.enough, few.card.ordersCounted, few.card.minOrders, few.card.metrics], ["ready", false, 3, 4, {}]);
  const json = JSON.stringify(few);
  assert.ok(!/numerator|denominator|records|medianMinutes|bps/.test(json), "nothing to read between the lines: " + json);
  await policy({ ...POLICY, "scorecard.minOrders": "3" });
  const enough = await lib.loadSellerCard(sh.seller.id);
  assert.deepEqual([enough.card.enough, enough.card.metrics.DEFECT_RATE.numerator, enough.card.metrics.DEFECT_RATE.denominator], [true, 3, 3]);
  // Only the metrics the owner picked are sent.
  await policy({ ...POLICY, "scorecard.metrics": "CANCELLATION" });
  assert.deepEqual(Object.keys((await lib.loadSellerCard(sh.seller.id)).card.metrics), ["CANCELLATION"]);
  // With the values unset the card is off, and says nothing about the seller's orders.
  await clean();
  const off = await lib.loadSellerCard(sh.seller.id);
  assert.deepEqual([off.state, off.card], ["off", null]);
  assert.equal(await lib.loadSellerCard("no-such-seller"), null);
});

test("a seller reads only their own card: another seller's id in the address is a 404, and the admin routes refuse a seller", { skip }, async () => {
  await policy(POLICY);
  const [mine, theirs] = [await seller(), await seller()];
  for (const sh of [mine, theirs]) for (let i = 0; i < 3; i++) await sale(sh);
  await lib.runScorecards({ now: NOW });
  const page = loadServer("src/pages/account/seller/performance.tsx", base).getServerSideProps;
  const visit = async (userRow, query) => {
    site.session = { id: userRow.id, email: userRow.email, adminRole: null, role: "PROVIDER" };
    const res = { setHeader() {} };
    return page({ req: {}, res, query, resolvedUrl: "/account/seller/performance" });
  };
  const own = await visit(mine.owner, {});
  assert.equal(own.props.data.sellerId, mine.seller.id);
  assert.equal((await visit(mine.owner, { sellerId: mine.seller.id })).props.data.name, mine.seller.displayName);
  const peek = await visit(mine.owner, { sellerId: theirs.seller.id });
  assert.deepEqual(peek, { notFound: true });
  assert.ok(!JSON.stringify(own).includes(theirs.seller.displayName) && !JSON.stringify(own).includes(theirs.seller.id));
  assert.deepEqual(await visit(await user(), {}), { notFound: true }, "someone with no shop");
  site.session = null;
  assert.match((await page({ req: {}, res: { setHeader() {} }, query: {}, resolvedUrl: "/x" })).redirect.destination, /^\/signin/);
  // The admin routes won't show a seller anything, their own card included.
  for (const [route, query] of [["scorecards/index", {}], ["scorecards/index", { sellerId: theirs.seller.id }], ["scorecards/index", { sellerId: mine.seller.id }], ["overdue", {}]]) {
    const r = await api("admin/market/" + route, { as: { id: mine.owner.id, email: mine.owner.email, adminRole: null, role: "PROVIDER" }, method: "GET", query });
    assert.equal(r.code, 403, route);
  }
  assert.equal((await api("admin/market/scorecards/run", { as: { id: mine.owner.id, email: mine.owner.email, adminRole: null }, method: "POST" })).code, 403);
  // The page's links are the seller's own.
  const links = own.props.data.card.metrics.DEFECT_RATE.records.items;
  assert.ok(Array.isArray(links));
});

test("an admin sees every seller, one seller's card, and 'Run now' only works the numbers out again", { skip }, async () => {
  await policy(POLICY);
  const sh = await seller();
  for (let i = 0; i < 3; i++) await openCase(sh, await sale(sh, { paidAt: new Date(Date.now() - 3 * DAY) }));
  const admin = { id: superAdmin.id, email: superAdmin.email, adminRole: "SUPER_ADMIN" };
  const before = await db.marketSubOrder.count();
  const ran = await api("admin/market/scorecards/run", { as: admin, method: "POST" });
  assert.equal(ran.code, 200);
  assert.deepEqual([ran.body.off, ran.body.failed], [false, 0]);
  assert.equal(await db.marketSubOrder.count(), before);
  assert.equal((await audits("all", "market.scorecard.run")).filter((a) => a.actorEmail === superAdmin.email).length >= 1, true);
  const one = await api("admin/market/scorecards/index", { as: { ...admin, adminRole: "ADMIN" }, method: "GET", query: { sellerId: sh.seller.id } });
  assert.equal(one.code, 200);
  assert.deepEqual([one.body.sellerId, one.body.state, one.body.inform.level], [sh.seller.id, "ready", "off"]);
  assert.equal((await api("admin/market/scorecards/index", { as: admin, method: "GET", query: { sellerId: "nope" } })).code, 404);
  const list = await api("admin/market/scorecards/index", { as: admin, method: "GET", query: { page: "1" } });
  assert.equal(list.code, 200);
  assert.equal(list.body.policyOn, true);
  assert.ok(list.body.rows.length >= 1 && list.body.rows.every((r) => r.state !== undefined));
  await clean();
  const off = await api("admin/market/scorecards/run", { as: admin, method: "POST" });
  assert.deepEqual([off.code, off.body.off, off.body.computed], [200, true, 0]);
});

test("the 12-month counter warns at 75% of both thresholds, counts physical goods that were really sold, and says to check", { skip }, async () => {
  const sh = await seller();
  const now = new Date();
  const recent = (days) => new Date(now.getTime() - days * DAY);
  await policy({ "inform.salesCount": "4", "inform.grossCents": "10000" });
  const level = async () => (await lib.loadAdminCard(sh.seller.id, now)).inform;
  assert.equal((await level()).level, "below");
  await sale(sh, { paidAt: recent(10), gross: 2500 });
  await sale(sh, { paidAt: recent(20), gross: 2500 });
  assert.deepEqual([(await level()).count, (await level()).level], [{ sales: 2, grossCents: 5000 }, "below"]);
  await sale(sh, { paidAt: recent(30), gross: 2500 });
  assert.deepEqual([(await level()).count, (await level()).level], [{ sales: 3, grossCents: 7500 }, "near"], "3 of 4 sales and exactly 75% of the amount");
  // None of these count: a test order, a canceled one, a refunded one, a service, a digital item and a sale from over a year ago.
  await sale(sh, { paidAt: recent(5), simulated: true });
  await sale(sh, { paidAt: recent(5), status: "CANCELED", canceledBy: sh.owner.id });
  await sale(sh, { paidAt: recent(5), status: "REFUNDED" });
  await sale(sh, { paidAt: recent(5), type: "SERVICE" });
  await sale(sh, { paidAt: recent(5), type: "GOODS_DIGITAL" });
  await sale(sh, { paidAt: recent(400) });
  assert.deepEqual((await level()).count, { sales: 3, grossCents: 7500 });
  await sale(sh, { paidAt: recent(40), gross: 2500 });
  assert.deepEqual([(await level()).count, (await level()).level], [{ sales: 4, grossCents: 10000 }, "reached"]);
  await policy({ "inform.salesCount": "4" });
  assert.equal((await level()).level, "off", "the amount isn't set, so the warning is off");
  await clean();
  assert.deepEqual([(await level()).level, (await level()).thresholds], ["off", { salesCount: null, grossCents: null }]);
});

// ---- Overdue orders ----

const ship = (sh, subOrderId) => fulfil.shipSubOrder({ subOrderId, sellerId: sh.seller.id, input: { carrier: "UPS", trackingNumber: "1Z999AA10123456784" }, by: by() });
const paidAtOf = async (o) => (await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } })).paidAt;
const queue = (now) => sweepLib.loadOverdueQueue(1, now);

test("the overdue list holds paid orders past handling time with no tracking number, and one part of a split order doesn't drag in the others", { skip }, async () => {
  const [a, b] = [await shop(), await shop()];
  const o = await paid(s, { shops: [a, b] });
  const [subA, subB] = [o.subs.find((x) => x.sellerId === a.seller.id), o.subs.find((x) => x.sellerId === b.seller.id)];
  const paidAt = await paidAtOf(o);
  await quiet(() => ship(b, subB.id));
  const day1 = new Date(paidAt.getTime() + 1 * DAY);
  const day3 = new Date(paidAt.getTime() + 3 * DAY);
  const mine = (q) => q.rows.filter((r) => r.orderId === o.orderId);
  assert.deepEqual(mine(await queue(day1)), [], "still inside the handling time");
  assert.deepEqual(mine(await queue(new Date(paidAt.getTime() + 2 * DAY))), [], "the last moment of it");
  const late = mine(await queue(day3));
  assert.equal(late.length, 1);
  assert.deepEqual([late[0].subOrderId, late[0].sellerId, late[0].daysLate, late[0].otherParts, late[0].blocked, late[0].warnedAt], [subA.id, a.seller.id, 1, { total: 1, shipped: 1 }, null, null]);
  assert.equal(late[0].simulated, true);
  assert.equal((await queue(day3)).autoCancel.on, false);
  // A tracking number, even on an order whose status never moved, takes it off the list.
  await db.marketSubOrder.update({ where: { id: subA.id }, data: { trackingNumber: "1Z0000000000" } });
  assert.deepEqual(mine(await queue(day3)), []);
  await db.marketSubOrder.update({ where: { id: subA.id }, data: { trackingNumber: null, status: "ACCEPTED", acceptedAt: new Date() } });
  assert.equal(mine(await queue(day3)).length, 1, "accepted but not shipped is still overdue");
  // No handling time promised means it can't be late.
  await db.marketSubOrder.update({ where: { id: subA.id }, data: { handlingDays: null } });
  assert.deepEqual(mine(await queue(day3)), []);
  // Pages hold 25 and say how many there are.
  const q = await sweepLib.loadOverdueQueue(1, new Date(paidAt.getTime() + 400 * DAY));
  assert.ok(q.total >= 0 && q.page === 1 && q.pages >= 1);
});

const WARN = { "sla.autoCancel": "1", "sla.cancelGraceHours": "24" };
const state = (id) => db.marketSubOrder.findUniqueOrThrow({ where: { id }, select: { status: true, canceledBy: true, trackingNumber: true } });
const sweepAt = (now) => sweepLib.runOverdueSweep({ now, loadGateway: async () => s.gw });
const told = (userId) => db.notification.count({ where: { userId, type: "MARKET_ORDER_OVERDUE" } });

test("canceling an unshipped order is off unless both values are set, and then does nothing at all", { skip }, async () => {
  const sh = await shop();
  const o = await paid(s, { shops: [sh] });
  mails.length = 0;
  const late = new Date((await paidAtOf(o)).getTime() + 30 * DAY);
  for (const values of [{}, { "sla.autoCancel": "0", "sla.cancelGraceHours": "24" }, { "sla.autoCancel": "1" }, { "sla.cancelGraceHours": "24" }, { "sla.autoCancel": "maybe", "sla.cancelGraceHours": "24" }]) {
    await policy(values);
    assert.deepEqual(await sweepAt(late), { off: true, warned: 0, waiting: 0, canceled: 0, skipped: 0, failed: 0, more: false }, JSON.stringify(values));
  }
  assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: o.sub } }), 0);
  assert.equal((await state(o.sub)).status, "PAID");
  assert.equal(await told(sh.owner.id), 0);
  assert.equal(mails.length, 0);
  assert.equal(s.made("createRefund").length, 0);
});

test("with canceling on, the seller is warned once, the order waits out the warning, and then the buyer gets everything back through the seller's own cancel", { skip }, async () => {
  await policy(WARN);
  const sh = await shop();
  const o = await paid(s, { shops: [sh] });
  const paidAt = await paidAtOf(o);
  mails.length = 0;
  const at = (hours) => new Date(paidAt.getTime() + 3 * DAY + hours * HOUR);
  // Not late yet: nothing happens.
  assert.equal((await sweepAt(new Date(paidAt.getTime() + DAY))).warned, 0);
  assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: o.sub } }), 0);

  const first = await sweepAt(at(0));
  assert.ok(first.warned >= 1 && first.canceled === 0 && first.failed === 0);
  const warning = await db.marketOverdueWarning.findUniqueOrThrow({ where: { subOrderId: o.sub } });
  assert.equal(warning.cancelAfter.getTime() - warning.warnedAt.getTime(), 24 * HOUR);
  assert.equal(await told(sh.owner.id), 1);
  assert.equal(mails.filter((m) => m.to === sh.owner.email && /handling time/.test(m.subject)).length, 1);
  assert.match(mails.find((m) => m.to === sh.owner.email && /handling time/.test(m.subject)).text, /24 hours/);
  assert.equal((await state(o.sub)).status, "PAID");

  // Again at once, and just before the time is up: still waiting, no second warning.
  await sweepAt(at(0));
  const nearly = await sweepAt(new Date(warning.cancelAfter.getTime() - 1));
  assert.equal(nearly.canceled, 0);
  assert.equal((await state(o.sub)).status, "PAID");
  assert.equal(await told(sh.owner.id), 1);
  assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: o.sub } }), 1);

  const done = await sweepAt(warning.cancelAfter);
  assert.ok(done.canceled >= 1 && done.failed === 0);
  const after = await state(o.sub);
  assert.deepEqual([after.status, after.canceledBy, after.trackingNumber], ["CANCELED", "system:overdue", null]);
  const refunds = await db.marketRefund.findMany({ where: { orderId: o.orderId } });
  assert.equal(refunds.length, 1);
  assert.deepEqual([refunds[0].nonce, refunds[0].subOrderId, refunds[0].amountCents > 0], ["cancel:" + o.sub, o.sub, true]);
  assert.equal(s.made("createRefund").length, 1);
  assert.equal((await audits(o.sub, "market.suborder.canceled")).length, 1);
  assert.equal((await audits(o.sub, "market.suborder.overdue_canceled")).length, 1);
  await checkLedger(assert, o.orderId);
  // Done once: a later run finds nothing to do for it.
  await sweepAt(new Date(warning.cancelAfter.getTime() + DAY));
  assert.equal(s.made("createRefund").length, 1);
  // It counts against the seller's cancellations, as the seller not shipping.
  const { card } = await lib.computeScorecard({ id: sh.seller.id, timezone: "UTC" }, new Date(), { start: new Date(paidAt.getTime() - DAY), end: new Date(paidAt.getTime() + DAY) });
  assert.deepEqual([card.metrics.CANCELLATION.numerator, card.metrics.CANCELLATION.denominator], [1, 1]);
});

test("an order that gets a tracking number after the warning is never canceled", { skip }, async () => {
  await policy(WARN);
  const sh = await shop();
  const o = await paid(s, { shops: [sh] });
  const paidAt = await paidAtOf(o);
  const warnedAt = new Date(paidAt.getTime() + 3 * DAY);
  await sweepAt(warnedAt);
  const { cancelAfter } = await db.marketOverdueWarning.findUniqueOrThrow({ where: { subOrderId: o.sub } });
  await quiet(() => ship(sh, o.sub));
  const r = await sweepAt(new Date(cancelAfter.getTime() + HOUR));
  assert.equal(r.canceled, 0);
  const after = await state(o.sub);
  assert.deepEqual([after.status, after.trackingNumber], ["SHIPPED", "1Z999AA10123456784"]);
  assert.equal(s.made("createRefund").length, 0);
});

test("a tracking number is a stop even when the order's status says it hasn't shipped, and a warning that's old enough changes nothing", { skip }, async () => {
  await policy(WARN);
  const sh = await shop();
  const o = await paid(s, { shops: [sh] });
  const paidAt = await paidAtOf(o);
  await db.marketOverdueWarning.create({ data: { subOrderId: o.sub, warnedAt: new Date(paidAt.getTime() + 3 * DAY), cancelAfter: new Date(paidAt.getTime() + 4 * DAY) } });
  await db.marketSubOrder.update({ where: { id: o.sub }, data: { trackingNumber: "1Z0000000001" } });
  const r = await sweepAt(new Date(paidAt.getTime() + 20 * DAY));
  assert.equal(r.canceled, 0);
  assert.equal((await state(o.sub)).status, "PAID");
  assert.equal(s.made("createRefund").length, 0);
  // The last look before canceling also refuses it. Without a tracking number the same call goes through.
  const gate = async () => s.gw;
  const late = new Date(paidAt.getTime() + 20 * DAY);
  assert.equal(await sweepLib.cancelIfStillOverdue({ subOrderId: o.sub, sellerId: sh.seller.id, now: late, loadGateway: gate }), "skipped");
  assert.deepEqual([(await state(o.sub)).status, s.made("createRefund").length], ["PAID", 0]);
  const plain = await paid(s, { shops: [sh] });
  assert.equal(await sweepLib.cancelIfStillOverdue({ subOrderId: plain.sub, sellerId: sh.seller.id, now: late, loadGateway: gate }), "canceled");
  assert.equal(await sweepLib.cancelIfStillOverdue({ subOrderId: plain.sub, sellerId: sh.seller.id, now: late, loadGateway: gate }), "skipped", "and not twice");
  // Nor for a seller it doesn't belong to.
  const o4 = await paid(s, { shops: [sh] });
  assert.equal(await sweepLib.cancelIfStillOverdue({ subOrderId: o4.sub, sellerId: (await shop()).seller.id, now: late, loadGateway: gate }), "skipped");
  // The same goes for an order that was shipped in the normal way.
  const o2 = await paid(s, { shops: [sh] });
  await quiet(() => ship(sh, o2.sub));
  await db.marketOverdueWarning.create({ data: { subOrderId: o2.sub, warnedAt: new Date(paidAt.getTime() + 3 * DAY), cancelAfter: new Date(paidAt.getTime() + 4 * DAY) } });
  assert.equal((await sweepAt(new Date(paidAt.getTime() + 20 * DAY))).canceled, 0);
  assert.equal((await state(o2.sub)).status, "SHIPPED");
});

/** Everything that leaves an overdue order for a person, each put on the order the way it would be found. */
const BLOCKS = {
  "under review": [/under review/, (o) => db.marketPayoutHold.create({ data: { subOrderId: o.sub, sellerId: o.seller.id, reason: "SELLER_REVIEW", placedBy: "t" } })],
  "on hold": [/on hold/, (o) => db.marketPayoutHold.create({ data: { subOrderId: o.sub, sellerId: o.seller.id, reason: "MANUAL", placedBy: "t" } })],
  "open case": [/case is open/, async (o) => openCase({ seller: o.seller }, { ...o, lines: [(await lineOf(o)).id] }, { status: "OPEN", outcome: null, resolvedAt: null, createdAt: new Date() })],
  "refund waiting": [/hasn't finished/, (o) => runningRefund(o, "PENDING")],
  "refund at the bank": [/hasn't finished/, (o) => runningRefund(o, "PROCESSING")],
  "part refunded": [/already refunded/, async (o) => db.marketOrderLine.update({ where: { id: (await lineOf(o)).id }, data: { refundedCents: 100 } })],
  "shipping refunded": [/already refunded/, (o) => db.marketSubOrder.update({ where: { id: o.sub }, data: { shippingRefundedCents: 100 } })],
};
const lineOf = (o) => db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
const runningRefund = (o, status) => db.marketRefund.create({ data: { id: "mrf_" + rnd(), orderId: o.orderId, paymentId: o.payment.id, subOrderId: o.sub, amountCents: 100, status, settledAt: new Date(), reason: "test", initiatedBy: "t", nonce: "n-" + rnd(), allocation: [], simulated: true } });
/** Puts the day an order was paid somewhere else, to say which one is the oldest. */
const paidOn = (o, paidAt) => db.marketOrder.update({ where: { id: o.orderId }, data: { paidAt } });

test("an overdue order under review, on hold, with an open case, a refund on its way or already part refunded is left for an admin: no warning, no cancel", { skip }, async () => {
  await policy(WARN);
  const sh = await shop();
  const orders = {};
  for (const [name, [, setup]] of Object.entries(BLOCKS)) {
    orders[name] = await paid(s, { shops: [sh] });
    await setup(orders[name]);
  }
  const paidAt = await paidAtOf(orders["shipping refunded"]);
  const q = await queue(new Date(paidAt.getTime() + 3 * DAY));
  for (const [name, o] of Object.entries(orders)) assert.match(q.rows.find((r) => r.subOrderId === o.sub)?.blocked ?? "", BLOCKS[name][0], name + " is listed with why");
  for (const days of [3, 30]) {
    const r = await sweepAt(new Date(paidAt.getTime() + days * DAY));
    assert.deepEqual(r, { off: false, warned: 0, waiting: 0, canceled: 0, skipped: Object.keys(BLOCKS).length, failed: 0, more: false });
  }
  for (const [name, o] of Object.entries(orders)) {
    assert.equal((await state(o.sub)).status, "PAID", name);
    assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: o.sub } }), 0, name);
  }
  assert.equal(s.made("createRefund").length, 0);
});

test("whatever turns up after the sweep read its list stops the cancellation: each reason is looked for again before the money moves", { skip }, async () => {
  const sh = await shop();
  const gate = async () => s.gw;
  for (const [name, [, setup]] of Object.entries(BLOCKS)) {
    const o = await paid(s, { shops: [sh] });
    const paidAt = await paidAtOf(o);
    await db.marketOverdueWarning.create({ data: { subOrderId: o.sub, warnedAt: new Date(paidAt.getTime() + 3 * DAY), cancelAfter: new Date(paidAt.getTime() + 4 * DAY) } });
    await setup(o);
    assert.equal(await sweepLib.cancelIfStillOverdue({ subOrderId: o.sub, sellerId: sh.seller.id, now: new Date(paidAt.getTime() + 20 * DAY), loadGateway: gate }), "skipped", name);
    assert.deepEqual([(await state(o.sub)).status, await db.marketRefund.count({ where: { nonce: "cancel:" + o.sub } })], ["PAID", 0], name);
  }
  assert.equal(s.made("createRefund").length, 0);
});

test("a case that is being opened at that very moment wins: the last look waits for the order's lock", { skip }, async () => {
  const o = await paid(s);
  const line = await lineOf(o);
  const late = new Date((await paidAtOf(o)).getTime() + 20 * DAY);
  let canceling;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${o.orderId}))`;
    canceling = sweepLib.cancelIfStillOverdue({ subOrderId: o.sub, sellerId: o.seller.id, now: late, loadGateway: async () => s.gw });
    let waiting = 0;
    for (let i = 0; i < 200 && waiting === 0; i++) {
      await new Promise((done) => setTimeout(done, 25));
      [{ waiting }] = await tx.$queryRaw`SELECT count(*)::int AS waiting FROM pg_locks l JOIN pg_database d ON d.oid = l.database WHERE d.datname = current_database() AND l.locktype = 'advisory' AND NOT l.granted AND l.objid = (hashtext(${o.orderId})::bigint & 4294967295)::oid`;
    }
    assert.equal(waiting, 1, "the cancellation waits its turn");
    await tx.marketCase.create({ data: { orderId: o.orderId, subOrderId: o.sub, lineId: line.id, buyerId: buyer.id, sellerId: o.seller.id, kind: "NOT_RECEIVED", status: "OPEN", quantity: 1, buyerStatement: "It never came.", requestedCents: 1000, policySnapshot: {} } });
  }, { timeout: 20_000 });
  assert.equal(await canceling, "skipped");
  assert.deepEqual([(await state(o.sub)).status, s.made("createRefund").length], ["PAID", 0]);
});

test("old orders that wait or are left for an admin never keep a newer one from its turn, and a run that can't do them all says so", { skip }, async () => {
  await policy(WARN);
  const sh = await shop();
  const start = new Date("2026-06-01T12:00:00Z");
  const old = [];
  for (const [, setup] of Object.values(BLOCKS)) {
    const o = await paid(s, { shops: [sh] });
    await paidOn(o, start);
    await setup(o);
    old.push(o);
  }
  const waiting = await paid(s, { shops: [sh] });
  await paidOn(waiting, start);
  const now = new Date(start.getTime() + 10 * DAY);
  await db.marketOverdueWarning.create({ data: { subOrderId: waiting.sub, warnedAt: now, cancelAfter: new Date(now.getTime() + DAY) } });
  const inTime = await paid(s, { shops: [sh] });
  await paidOn(inTime, new Date(now.getTime() - 2 * DAY));
  // One with a longer handling time was paid first but isn't late.
  const slow = await paid(s, { shops: [sh] });
  await paidOn(slow, start);
  await db.marketSubOrder.update({ where: { id: slow.sub }, data: { handlingDays: 10 } });
  const [toCancel, toWarn] = [await paid(s, { shops: [sh] }), await paid(s, { shops: [sh] })];
  await paidOn(toCancel, new Date(start.getTime() + DAY));
  await db.marketOverdueWarning.create({ data: { subOrderId: toCancel.sub, warnedAt: new Date(now.getTime() - 2 * DAY), cancelAfter: now } });
  await paidOn(toWarn, new Date(start.getTime() + 2 * DAY));

  const run = () => quiet(() => sweepLib.runOverdueSweep({ now, limit: 1, loadGateway: async () => s.gw }));
  const counts = { off: false, waiting: 1, skipped: old.length, failed: 0 };
  assert.deepEqual(await run(), { ...counts, warned: 0, canceled: 1, more: true });
  assert.equal((await state(toCancel.sub)).status, "CANCELED");
  assert.deepEqual(await run(), { ...counts, warned: 1, canceled: 0, more: false });
  assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: toWarn.sub } }), 1);
  assert.deepEqual(await run(), { ...counts, waiting: 2, warned: 0, canceled: 0, more: false });
  for (const o of [inTime, slow]) assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: o.sub } }), 0);
  // The list has them all, oldest first, and none that is in time.
  const q = await queue(now);
  const ids = q.rows.map((r) => r.subOrderId);
  assert.deepEqual([q.total, ids.at(-1), ids.includes(inTime.sub), ids.includes(slow.sub)], [old.length + 2, toWarn.sub, false, false]);
  assert.deepEqual((await sweepLib.loadOverdueQueue(2, now)).rows, []);
});

test("while the marketplace is off nobody is warned and nothing is canceled, and a warning that was sent stays on record", { skip }, async () => {
  await policy(WARN);
  const [warned, fresh] = [await paid(s), await paid(s)];
  const now = new Date((await paidAtOf(fresh)).getTime() + 20 * DAY);
  await db.marketOverdueWarning.create({ data: { subOrderId: warned.sub, warnedAt: new Date(now.getTime() - 5 * DAY), cancelAfter: new Date(now.getTime() - 4 * DAY) } });
  mails.length = 0;
  marketOn = false;
  assert.deepEqual(await sweepAt(now), { off: true, warned: 0, waiting: 0, canceled: 0, skipped: 0, failed: 0, more: false });
  assert.deepEqual([(await state(warned.sub)).status, await told(fresh.owner.id), mails.length, s.made("createRefund").length], ["PAID", 0, 0, 0]);
  assert.equal(await db.marketOverdueWarning.count({ where: { subOrderId: warned.sub } }), 1);
  assert.equal((await queue(now)).total, 2, "the list is still there to read");
  marketOn = true;
  const r = await quiet(() => sweepAt(now));
  assert.deepEqual([r.warned, r.canceled], [1, 1]);
});
