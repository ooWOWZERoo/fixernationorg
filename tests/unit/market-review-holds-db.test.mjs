// Which review holds stop what, and when they end: bounced refunds, failed cancels and refunds
// made in Stripe. Against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import {
  account, api, by, checkLedger, db, deliver, event, giveBack, holds, order, owed, paid, pay, prepare, quiet, refund, refunds, refusal, rnd, shop, skip, sold, stripe, superAdmin, timeout,
} from "./_market-money.mjs";

before(prepare);
after(disconnect);
const cancel = (s, o, i = 0) => quiet(() => refund.cancelSubOrder({ subOrderId: o.subs[i].id, sellerId: o.sellers[i].seller.id, reason: "No stock left", by: { actor: { id: o.sellers[i].owner.id, email: o.sellers[i].owner.email } } }, async () => s.gw));
const failedCancel = async (s, o, i = 0) => {
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw refusal("insufficient_funds"); };
  assert.equal((await cancel(s, o, i)).state, "failed");
  s.fault = null;
};
const openHolds = (o) => db.marketPayoutHold.findMany({ where: { subOrder: { orderId: o.orderId }, reason: "SELLER_REVIEW", releasedAt: null }, orderBy: [{ placedAt: "asc" }, { id: "asc" }] });
const note = async (o) => (await order(o.orderId)).reviewReason;
const alerts = (o, title) => db.notification.count({ where: { userId: superAdmin.id, title, link: "/admin/market/orders/" + o.orderId } });
const finish = (o) => holds.finishReview({ orderId: o.orderId, note: "Looked at it", confirmed: true, by: by() });
const bounce = async (s, o, row) => assert.equal((await event(s, "refund.failed", { id: row.stripeRefundId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: row.id } })).status, 200);
const outside = async (s, o, cents, total) => {
  const made = await s.gw.createRefund({ paymentIntentId: o.payment.stripePaymentIntentId, amountCents: cents, idempotencyKey: "mkt-refund-outside" + rnd() });
  assert.equal((await event(s, "charge.refunded", { id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded: total })).status, 200);
  return made;
};
/** Stripe's list says these were sent back by the bank. */
const markFailed = (s, ids) => {
  const { listRefunds } = s.gw;
  s.gw.listRefunds = async (i) => { const p = await listRefunds(i); return { ...p, data: p.data.map((x) => (ids.includes(x.id) ? { ...x, status: "failed" } : x)) }; };
};

test("a seller whose refund bounced isn't netted down on another order until the review is over", { skip }, async () => {
  const s = stripe();
  const sh = await shop();
  const o = await sold(s, { shops: [sh] });
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw refusal("balance_insufficient"); };
  assert.equal((await giveBack(s, o)).state, "done");
  s.fault = null;
  const debt = 0 - (await owed(o.sub));
  assert.ok(debt > 0);
  await bounce(s, o, (await refunds(o.orderId))[0]);
  const next = await sold(s, { shops: [sh], items: [[{ priceCents: 20_000 }, 1]] });
  const earned = await owed(next.sub);
  assert.deepEqual(await pay(s, next.sub), { state: "paid", reason: null, sentCents: earned, offsetCents: 0 });
  assert.equal(await owed(o.sub), 0 - debt);
  // An admin decided the debt stands, so R9 applies again.
  await finish(o);
  const third = await sold(s, { shops: [sh], items: [[{ priceCents: 20_000 }, 1]] });
  assert.equal((await pay(s, third.sub)).offsetCents, debt);
  await checkLedger(assert, o.orderId, next.orderId, third.orderId);
});

test("one seller's failed cancel doesn't stop the other seller's cancel or payout", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await failedCancel(s, o);
  assert.equal((await cancel(s, o, 1)).state, "done");
  assert.deepEqual((await openHolds(o)).map((h) => h.subOrderId), [o.sub]);
  const p = await paid(s, { shops: [await shop(), await shop()] });
  await failedCancel(s, p);
  await deliver(p.subs[1].id);
  const earned = await owed(p.subs[1].id);
  assert.deepEqual(await pay(s, p.subs[1].id), { state: "paid", reason: null, sentCents: earned, offsetCents: 0 });
});

test("a review of the whole order stops every seller's cancel and payout", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await outside(s, o, 500, 500);
  for (const i of [0, 1]) await assert.rejects(cancel(s, o, i), (e) => e.code === "under_review");
  for (const x of o.subs) {
    await deliver(x.id);
    assert.equal((await pay(s, x.id)).reason, "held");
  }
});

for (const reviewed of [true, false]) {
  test("a Dashboard refund that replaces a failed one is flagged again, with the first review " + (reviewed ? "finished" : "still open"), { skip }, async () => {
    const s = stripe();
    const o = await sold(s);
    const title = "A marketplace refund needs sorting out";
    const first = await outside(s, o, 700, 700);
    markFailed(s, [first.id]);
    await event(s, "refund.failed", { id: first.id, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: 700, metadata: {} });
    if (reviewed) await finish(o);
    const before_ = (await openHolds(o)).length;
    await outside(s, o, 700, 700);
    assert.deepEqual([(await openHolds(o)).length, await alerts(o, title)], [before_ + 1, 2]);
    assert.match(await note(o), /Dashboard, \$7\.00 in all/);
    // Hearing about the same one again isn't news.
    await event(s, "charge.refunded", { id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded: 700 });
    assert.deepEqual([(await openHolds(o)).length, await alerts(o, title)], [before_ + 1, 2]);
  });
}

test("sending a canceled part's refund again clears its hold and note, once all of it is back", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await failedCancel(s, o);
  const l = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  // The other seller's refund, and part of this one, don't settle it.
  await giveBack(s, o, { parts: [o.subs[1].id] });
  await giveBack(s, o, { lines: [{ lineId: l.id, cents: 1000 }] });
  assert.equal((await openHolds(o)).length, 1);
  // Neither does one Stripe hasn't answered about.
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw timeout(); };
  const r = await giveBack(s, o, { parts: [o.sub] });
  assert.equal(r.state, "waiting");
  assert.equal((await openHolds(o)).length, 1);
  await assert.rejects(finish(o), (e) => e.code === "refund_owed");
  s.fault = null;
  assert.equal((await quiet(() => refund.runRefund(s.gw, r.refundId, { resumed: true, by: by() }))).state, "done");
  assert.deepEqual([(await openHolds(o)).length, await note(o)], [0, null]);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0 - o.payment.totalCents);
  await checkLedger(assert, o.orderId);
});

test("finishing a review can't drop a canceled part's refund, but still ends the rest of it", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await failedCancel(s, o);
  const [hold] = await openHolds(o);
  await outside(s, o, 100, 100);
  assert.equal((await openHolds(o)).length, 3);
  assert.deepEqual(await finish(o), { released: 2 });
  assert.deepEqual((await openHolds(o)).map((h) => h.id), [hold.id]);
  assert.match(await note(o), /^The seller canceled part of this order[^\n]*$/);
  for (const body of [{ action: "finish_review", orderId: o.orderId }, { action: "release", holdId: hold.id }]) {
    const r = await api("admin/market/holds", { as: superAdmin, body: { ...body, note: "Looked at it", confirmed: true } });
    assert.deepEqual([r.code, r.body.code], [409, "refund_owed"], body.action);
  }
  assert.equal((await openHolds(o)).length, 1);
});

test("a bounce on a refund that was already left to an admin is raised, once", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const l = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const real = s.gw.createRefund;
  s.gw.createRefund = async (i) => {
    const out = await real(i);
    // Another run is refused, and somebody else refunds the line meanwhile, so this one no longer fits.
    await quiet(() => refund.runRefund({ ...s.gw, listRefunds: async () => ({ data: [], hasMore: false }), createRefund: async () => { throw refusal("resource_missing"); } }, i.metadata.marketRefundId, { resumed: true, by: "system" }));
    await db.marketOrderLine.update({ where: { id: l.id }, data: { refundedCents: l.grossCents - l.discountCents } });
    return out;
  };
  assert.equal((await giveBack(s, o)).state, "failed");
  const [row] = await refunds(o.orderId);
  assert.ok(row.stripeRefundId);
  // The refused run told the admins once already.
  const told = await alerts(o, "A marketplace refund failed");
  for (let i = 0; i < 2; i++) await bounce(s, o, row);
  assert.equal(await alerts(o, "A marketplace refund failed"), told + 1);
  assert.equal((await openHolds(o)).length, 2);
  // Releasing the first hold keeps the new note.
  await holds.releaseHold({ holdId: (await openHolds(o))[0].id, note: "Sorted that one", confirmed: true, by: by() });
  assert.match(await note(o), /^A refund of .* didn't reach the buyer/);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0);
});

test("a refund that Stripe called failed straight away isn't raised again by its event", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const real = s.gw.createRefund;
  s.gw.createRefund = async (i) => ({ ...(await real(i)), status: "failed" });
  assert.equal((await giveBack(s, o)).state, "failed");
  await bounce(s, o, (await refunds(o.orderId))[0]);
  assert.deepEqual([(await openHolds(o)).length, await alerts(o, "A marketplace refund failed")], [0, 0]);
});
