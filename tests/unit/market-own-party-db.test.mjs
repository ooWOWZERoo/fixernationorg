// An admin who bought an order, or owns or works for the shop, can't act on it. Real, throwaway Postgres.
// See _market-db.mjs for how to run it.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { api, audits, by, db, holds, paid, plainAdmin, prepare, quiet, refund, refunds, rnd, shop, site, skip, sold, stripe, superAdmin, transfers, user } from "./_market-money.mjs";

let s;
before(prepare);
after(disconnect);
beforeEach(() => { if (!skip) { s = stripe(); site.gw = s.gw; } });

const person = async (adminRole = "SUPER_ADMIN") => db.user.update({ where: { id: (await user()).id }, data: { adminRole } });
const as = (who) => ({ actor: { id: who.id, email: who.email }, ip: "1.2.3.4" });
const joins = (who, seller, role = "STAFF") => db.sellerMember.create({ data: { sellerId: seller.id, userId: who.id, role } });
const code = (want) => (err) => { assert.equal(err.code, want, String(err)); assert.equal(err.status, 403); return true; };
const hold = (o, reason = "CASE") => db.$transaction(async (tx) => {
  await holds.placePayoutHold(tx, { subOrderId: o.sub, reason, refId: "x-" + rnd(), note: "Waiting", by: "system", now: new Date() });
  return tx.marketPayoutHold.findFirstOrThrow({ where: { subOrderId: o.sub, reason, releasedAt: null } });
});
const refused = (resourceId) => audits(resourceId, "market.own_party.refused");

/** The same order seen from each side. The person is an admin in all three. */
const SIDES = {
  buyer: async (make) => { const me = await person(); return { me, o: await make({ who: me }) }; },
  owner: async (make) => {
    const me = await person(), o = await make({});
    await db.sellerMember.deleteMany({ where: { sellerId: o.seller.id } });
    await db.seller.update({ where: { id: o.seller.id }, data: { ownerUserId: me.id } });
    return { me, o };
  },
  staff: async (make) => { const me = await person(), o = await make({}); await joins(me, o.seller); return { me, o }; },
};

for (const [side, setup] of Object.entries(SIDES)) {
  test("money on their own order is refused, each time with an audit entry by id only: " + side, { skip }, async () => {
    const { me, o } = await setup((opts) => sold(s, opts));
    const caseHold = await hold(o), review = await hold(o, "SELLER_REVIEW");
    const [line] = await db.marketOrderLine.findMany({ where: { subOrderId: o.sub } });
    const send = { action: "send", lines: [{ lineId: line.id, cents: 100 }], shipping: [], reason: "Left at 12 Hidden Lane", waiverReason: null, nonce: "n-" + rnd() + "000", expectedCents: 100 };
    const row = await db.marketRefund.create({ data: { id: "mrf_" + rnd(), orderId: o.orderId, paymentId: o.payment.id, amountCents: 100, shippingCents: 0, taxCents: 0, reason: "x", initiatedBy: "test", nonce: "t-" + rnd(), allocation: [], simulated: true, status: "FAILED", settledAt: new Date() } });
    const route = "admin/market/orders/[id]/refund";
    const tries = {
      refund: [route, { id: o.orderId, body: send }],
      refund_finish: [route, { id: o.orderId, body: { action: "finish", refundId: row.id } }],
      hold_place: ["admin/market/holds", { body: { action: "place", subOrderId: o.sub, note: "Left at 12 Hidden Lane" } }],
      hold_release: ["admin/market/holds", { body: { action: "release", holdId: caseHold.id, note: "Left at 12 Hidden Lane" } }],
      review_finish: ["admin/market/holds", { body: { action: "finish_review", orderId: o.orderId, note: "Left at 12 Hidden Lane", confirmed: true } }],
      payout_retry: ["admin/market/payouts/run", { body: { subOrderId: o.sub } }],
    };
    for (const [what, [path, req]] of Object.entries(tries)) {
      const r = await api(path, { as: me, ...req });
      assert.deepEqual([r.code, r.body.code], [403, "own_order"], what + " " + JSON.stringify(r.body));
      assert.match(r.body.error, /another admin/);
    }
    await assert.rejects(refund.startRefundAgain({ orderId: o.orderId, firstId: row.id, reason: "Bounced back", waiverReason: null, nonce: "again-" + rnd(), expectedCents: 100, by: as(me) }, async () => s.gw), code("own_order"));
    const log = await refused(o.orderId);
    assert.deepEqual(log.map((a) => a.metadata.what).sort(), [...Object.keys(tries), "refund_again"].sort());
    for (const a of log) assert.deepEqual([a.actorId, a.resource, Object.keys(a.metadata)], [me.id, "MarketOrder", ["what"]]);
    // Nothing moved.
    assert.deepEqual([(await refunds(o.orderId)).length, s.calls.length, (await transfers(o.sub)).length], [1, 0, 0]);
    assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: o.sub, releasedAt: null } }), 2);
    assert.equal((await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } })).status, "PAID");

    // Somebody else can.
    assert.equal((await api("admin/market/holds", { as: superAdmin, body: { action: "release", holdId: caseHold.id, note: "The case is settled" } })).code, 200);
    assert.equal((await api("admin/market/holds", { as: superAdmin, body: { action: "release", holdId: review.id, note: "Looked at it", confirmed: true } })).code, 200);
    assert.equal((await api(route, { as: superAdmin, id: o.orderId, body: send })).body.refund.state, "done");
  });

  test("marking their own order as delivered is refused: " + side, { skip }, async () => {
    const { me, o } = await setup((opts) => paid(s, opts));
    await db.user.update({ where: { id: me.id }, data: { adminRole: "ADMIN" } });
    await db.marketSubOrder.update({ where: { id: o.sub }, data: { status: "SHIPPED", acceptedAt: new Date(), shippedAt: new Date(), carrier: "UPS", trackingNumber: "1Z999" } });
    const mark = (who) => api("admin/market/orders/[id]/delivered", { as: who, id: o.orderId, body: { subOrderId: o.sub, reason: "Phoned the buyer at 12 Hidden Lane" } });
    const r = await mark({ ...me, adminRole: "ADMIN" });
    assert.deepEqual([r.code, r.body.code], [403, "own_order"]);
    const sub = () => db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } });
    assert.deepEqual([(await sub()).status, (await sub()).payoutEligibleAt], ["SHIPPED", null]);
    assert.deepEqual((await refused(o.orderId)).map((a) => a.metadata), [{ what: "mark_delivered" }]);
    assert.deepEqual([(await mark(plainAdmin)).code, (await sub()).status], [200, "DELIVERED"]);
  });
}

test("joining the shop while a refund is starting counts too", { skip }, async () => {
  const o = await sold(s), me = await person();
  const [line] = await db.marketOrderLine.findMany({ where: { subOrderId: o.sub } });
  const terms = { orderId: o.orderId, reason: "It arrived broken", waiverReason: null, expectedCents: 100, by: as(me) };
  const joinFirst = async () => { await joins(me, o.seller); return s.gw; };
  await assert.rejects(quiet(() => refund.startRefund({ ...terms, nonce: "n-" + rnd(), request: { lines: [{ lineId: line.id, cents: 100 }], shipping: [] } }, joinFirst)), code("own_order"));
  await db.sellerMember.deleteMany({ where: { userId: me.id } });
  await assert.rejects(quiet(() => refund.startRefundAgain({ ...terms, nonce: "n-" + rnd(), firstId: "none" }, joinFirst)), code("own_order"));
  assert.deepEqual([(await refunds(o.orderId)).length, s.calls.length], [0, 0]);
});

test("one's own order is refused before Stripe or the buyer's payment page is touched", { skip }, async () => {
  const o = await sold(s), me = await person();
  await joins(me, o.seller);
  const asked = site.asked;
  let loaded = 0;
  const load = async () => { loaded += 1; return s.gw; };
  const terms = { orderId: o.orderId, reason: "It arrived broken", waiverReason: null, nonce: "n-" + rnd(), expectedCents: 100, by: as(me) };
  await assert.rejects(refund.startRefund({ ...terms, request: { lines: [], shipping: [] } }, load), code("own_order"));
  await assert.rejects(refund.startRefundAgain({ ...terms, firstId: "none" }, load), code("own_order"));
  assert.deepEqual([loaded, site.asked], [0, asked]);
});

test("nobody adds themselves to a shop's team", { skip }, async () => {
  const { seller } = await shop(), me = await person("ADMIN"), friend = await user();
  const add = (body) => api("admin/market/sellers/[id]/members", { as: me, id: seller.id, body: { role: "MANAGER", ...body } });
  for (const ref of [{ userId: me.id }, { email: me.email }, { email: me.email.toUpperCase() }]) {
    const r = await add(ref);
    assert.deepEqual([r.code, r.body.code], [403, "own_shop"], JSON.stringify(ref));
  }
  assert.equal(await db.sellerMember.count({ where: { sellerId: seller.id, userId: me.id } }), 0);
  assert.deepEqual((await refused(seller.id)).map((a) => a.metadata), Array(3).fill({ what: "member_add" }));
  assert.equal((await add({ userId: friend.id })).code, 201);
});

test("a tier takes a Super Admin who isn't part of the shop", { skip }, async () => {
  const { seller } = await shop(), me = await person();
  await joins(me, seller);
  const patch = (who, body) => api("admin/market/sellers/[id]/index", { as: who, id: seller.id, method: "PATCH", body });
  const tier = async () => (await db.seller.findUniqueOrThrow({ where: { id: seller.id } })).tier;
  const plain = await patch(plainAdmin, { tier: "TOP" });
  assert.deepEqual([plain.code, plain.body.code, await tier()], [403, "super_admin_only", "NEW"]);
  const own = await patch(me, { tier: "TOP", bio: "Hello" });
  assert.deepEqual([own.code, own.body.code, await tier()], [403, "own_shop", "NEW"]);
  assert.deepEqual((await refused(seller.id)).map((a) => a.metadata), [{ what: "tier" }]);
  // Any admin still saves the rest, and sending the tier it already has isn't a change.
  assert.equal((await patch(plainAdmin, { bio: "Hello", tier: "NEW" })).code, 200);
  assert.deepEqual([(await patch(superAdmin, { tier: "TOP" })).code, await tier()], [200, "TOP"]);
  const [log] = (await audits(seller.id, "market.seller.updated")).filter((a) => a.metadata.tierTo);
  assert.deepEqual([log.actorId, log.metadata.tierFrom, log.metadata.tierTo], [superAdmin.id, "NEW", "TOP"]);
});

test("nobody sets the fees of their own shop or its listings", { skip }, async () => {
  const sh = await shop(), me = await person();
  await joins(me, sh.seller);
  const { listingId } = await db.marketListingVariant.findUniqueOrThrow({ where: { id: await sh.listing() } });
  for (const [scope, scopeRef] of [["SELLER", sh.seller.id], ["PRODUCT", listingId]]) {
    const add = (who) => api("admin/market/terms/index", { as: who, body: { scope, scopeRef, takeRateBps: 100 } });
    const r = await add(me);
    assert.deepEqual([r.code, r.body.code], [403, "own_shop"], scope);
    assert.equal(await db.commercialTerms.count({ where: { scopeRef } }), 0);
    assert.equal((await add(superAdmin)).code, 201, scope);
  }
  assert.deepEqual((await refused(sh.seller.id)).map((a) => a.metadata), [{ what: "terms" }, { what: "terms" }]);
});

// ---- What people type stays on the row it's about ----

const PRIVATE = "Neighbor at 12 Hidden Lane, 717-555-0142, has the parcel";
const clean = (rows) => assert.doesNotMatch(JSON.stringify(rows.map((r) => r.metadata)), /Hidden|0142|parcel/);

test("a refund's reason and waiver are on the refund, and the audit log has only its id", { skip }, async () => {
  const o = await sold(s);
  const [line] = await db.marketOrderLine.findMany({ where: { subOrderId: o.sub } });
  const r = await quiet(() => refund.startRefund({ orderId: o.orderId, request: { lines: [{ lineId: line.id, cents: 1000 }], shipping: [] }, reason: PRIVATE, waiverReason: PRIVATE, nonce: "n-" + rnd(), expectedCents: 1000, by: by() }, async () => s.gw));
  assert.equal(r.state, "done");
  const log = await audits(r.refundId);
  assert.deepEqual(log.map((a) => a.action).sort(), ["market.refund.processing_waived", "market.refund.sent", "market.refund.started"]);
  clean(log);
  assert.equal(log.find((a) => a.action === "market.refund.started").metadata.feeOnUs, true);
  const [row] = await refunds(o.orderId);
  assert.deepEqual([row.reason, row.waiverReason], [PRIVATE, PRIVATE]);
  // The same for one that's sent again.
  await db.marketRefund.update({ where: { id: r.refundId }, data: { status: "FAILED" } });
  site.gw = { ...s.gw, listRefunds: async () => ({ data: [], hasMore: false }) };
  const again = await quiet(() => refund.startRefundAgain({ orderId: o.orderId, firstId: r.refundId, reason: PRIVATE, waiverReason: PRIVATE, nonce: "again:" + r.refundId, expectedCents: 1000, by: by() }, async () => site.gw));
  const started = await audits(again.refundId, "market.refund.started");
  assert.equal(started.length, 1);
  clean(started);
});

test("a hold's note is on the hold, a cancellation's reason is on its refund, and a release note is masked", { skip }, async () => {
  const o = await paid(s);
  await holds.placeManualHold({ subOrderId: o.sub, note: PRIVATE, by: by() });
  const [h] = await db.marketPayoutHold.findMany({ where: { subOrderId: o.sub } });
  assert.equal(h.note, PRIVATE);
  clean(await audits(h.id, "market.payout.hold_placed"));
  await holds.releaseHold({ holdId: h.id, note: PRIVATE, by: by() });
  const [released] = await audits(h.id, "market.payout.hold_released");
  assert.equal(released.metadata.note, "Neighbor at [redacted], [redacted], has the parcel");
  await db.marketOrder.update({ where: { id: o.orderId }, data: { reviewReason: PRIVATE } });
  await holds.finishReview({ orderId: o.orderId, note: PRIVATE, confirmed: true, by: by() });
  const [reviewed] = await audits(o.orderId, "market.order.review_cleared");
  assert.deepEqual(reviewed.metadata, { reviewReason: released.metadata.note, left: null, note: released.metadata.note });
  const c = await quiet(() => refund.cancelSubOrder({ subOrderId: o.sub, sellerId: o.seller.id, reason: PRIVATE, by: as(o.owner) }, async () => s.gw));
  const [canceled] = await audits(o.sub, "market.suborder.canceled");
  assert.equal(canceled.metadata.refundId, c.refundId);
  clean([canceled, ...(await audits(c.refundId))]);
  assert.equal((await refunds(o.orderId))[0].reason, PRIVATE);
});
