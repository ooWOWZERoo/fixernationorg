// What fno-test broke in SP-M3d-1: commission races, bounced refunds, refunds made in Stripe
// and review notes. Against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import {
  account, api, base, by, checkLedger, code, db, event, giveBack, holds, order, owed, paid, pay, payout, plainAdmin, prepare, quiet, refund, refunds, refusal, reversals, rnd, shop, skip, sold, stripe, superAdmin, sweep, timeout, transfers,
} from "./_market-money.mjs";

before(prepare);
after(disconnect);
const example = async (s, o = {}) => sold(s, { promoCode: await code(500, "0.05"), ...o });
const line = (o) => db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub }, orderBy: { id: "asc" } });
const mirror = (lineId) => db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: lineId } });
const negatives = (lineId) => db.commissionLedger.findMany({ where: { sourceType: "REVERSAL", sourceRef: { startsWith: lineId + ":" } } });
const cancel = (s, o, i = 0) => quiet(() => refund.cancelSubOrder({ subOrderId: o.subs[i].id, sellerId: o.sellers[i].seller.id, reason: "No stock left", by: { actor: { id: o.sellers[i].owner.id, email: o.sellers[i].owner.email } } }, async () => s.gw));
const charge = (o, amount_refunded) => ({ id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded });
/** A refund somebody made in the Stripe Dashboard, and the event about it. `total` is everything refunded on the charge by then. */
const outside = async (s, o, cents, total = cents) => {
  await s.gw.createRefund({ paymentIntentId: o.payment.stripePaymentIntentId, amountCents: cents, idempotencyKey: "mkt-refund-outside" + rnd() });
  assert.equal((await event(s, "charge.refunded", charge(o, total))).status, 200);
};
const openHolds = (o, reason = "SELLER_REVIEW") => db.marketPayoutHold.findMany({ where: { subOrder: { orderId: o.orderId }, reason, releasedAt: null }, orderBy: [{ placedAt: "asc" }, { id: "asc" }] });
const note = async (o) => (await order(o.orderId)).reviewReason;
const alerts = (o, title) => db.notification.count({ where: { userId: superAdmin.id, title, link: "/admin/market/orders/" + o.orderId } });
const old = () => db.$executeRaw`UPDATE "MarketTransferReversal" SET "createdAt" = NOW() - INTERVAL '3 days'`;

/** 250 was earned. Whatever order things ran in, it's gone once from the ledger, and the row agrees with it. */
async function commissionAgrees(lineId, left) {
  const entries = await db.marketLedgerEntry.findMany({ where: { lineId, account: "COMMISSION_PAYABLE" } });
  assert.equal(0 - entries.reduce((n, e) => n + e.amountCents, 0), left, "ledger");
  const m = await mirror(lineId);
  assert.equal(m.status === "REVERSED" ? 0 : Math.round(Number(m.commissionAmount) * 100), left, "row");
  assert.equal((await negatives(lineId)).length, 0, "a commission nobody was paid got a negative row");
  assert.equal(entries.filter((e) => e.type === "COMMISSION_REVERSAL").reduce((n, e) => n + e.amountCents, 0), 250 - left);
  return entries.filter((e) => e.type === "COMMISSION_REVERSAL").length;
}

test("an admin reversing a commission while a refund takes it back: once, whoever is first", { skip }, async () => {
  const { reverseLineCommission, changeMarketCommission } = loadServer("src/lib/market/commission.ts", base);
  const s = stripe();
  for (let i = 0; i < 25; i++) {
    const l = await line(await example(s));
    const m = await mirror(l.id);
    const cents = i % 3 === 0 ? 100 : 250;
    const jobs = [
      () => db.$transaction((tx) => reverseLineCommission(tx, { lineId: l.id, refundId: "mrf_" + rnd(), amountCents: cents }, "system"), { timeout: 20_000 }),
      () => db.$transaction((tx) => changeMarketCommission(tx, m.id, "reverse", { status: "REVERSED", reversedAt: new Date() }, "system"), { timeout: 20_000 }),
    ];
    const [a, b] = await Promise.allSettled((i % 2 ? jobs : jobs.reverse()).map((run) => run()));
    for (const r of [a, b]) if (r.status === "rejected") assert.equal(r.reason.code, "commission_changed", String(r.reason));
    const count = await commissionAgrees(l.id, 0);
    assert.ok(count === 1 || (cents === 100 && count === 2), "reversals: " + count);
  }
});

test("the same race through the Commissions page and a real refund, whole and in part", { skip }, async () => {
  const s = stripe();
  for (let i = 0; i < 25; i++) {
    const o = await example(s);
    const l = await line(o);
    const m = await mirror(l.id);
    const [r, a] = await Promise.all([
      giveBack(s, o, i % 2 ? { lines: [{ lineId: l.id, cents: 2000 }] } : {}),
      new Promise((done) => setTimeout(done, i * 3)).then(() => api("admin/commissions/[id]", { as: superAdmin, id: m.id, method: "PATCH", body: { action: "reverse", reason: "No longer due" } })),
    ]);
    assert.equal(r.state, "done");
    assert.ok([200, 409].includes(a.code), String(a.code));
    assert.ok(a.code === 200 || i % 2 === 0, "a partly refunded commission can still be reversed");
    await commissionAgrees(l.id, 0);
    await checkLedger(assert, o.orderId);
  }
});

test("a refund that bounces while its reversal is unclear: what Stripe took is put in the ledger", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "after") throw timeout(); };
  const r = await giveBack(s, o);
  assert.equal(r.state, "finishing");
  s.fault = null;
  const bounce = async (refundId) => {
    const row = await db.marketRefund.findUniqueOrThrow({ where: { id: refundId } });
    assert.equal((await event(s, "refund.failed", { id: row.stripeRefundId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: refundId } })).status, 200);
  };
  await bounce(r.refundId);
  assert.deepEqual([(await refunds(o.orderId))[0].status, (await reversals(o.sub))[0].status], ["FAILED", "PENDING"]);
  await sweep(s);
  assert.deepEqual((await reversals(o.sub)).map((x) => [x.status, x.amountCents]), [["SENT", 5060]]);
  assert.equal(await account(o.orderId, "PAYOUT_CLEARING"), 0);
  assert.equal((await transfers(o.sub))[0].reversedCents, 5060);
  assert.equal(s.made("createTransferReversal").length, 1);
  await checkLedger(assert, o.orderId);
});

test("one Stripe never made isn't sent after the bounce, and is closed once it's surely not coming", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  const r = await giveBack(s, o);
  s.fault = null;
  const [row] = await refunds(o.orderId);
  await event(s, "refund.failed", { id: row.stripeRefundId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: 5500, metadata: { marketRefundId: r.refundId } });
  await sweep(s);
  assert.equal((await reversals(o.sub))[0].status, "PENDING");
  // Retry on the Payouts page looks too, and doesn't send it either.
  assert.equal((await pay(s, o.sub)).state, "waiting");
  await old();
  await pay(s, o.sub);
  const [gone] = await reversals(o.sub);
  assert.equal(gone.status, "FAILED");
  assert.match(gone.failure, /didn't reach the buyer/);
  assert.equal(s.made("createTransferReversal").length, 1);
  assert.equal(await account(o.orderId, "PAYOUT_CLEARING"), -5060);
  assert.equal(await alerts(o, "A seller owes us money"), 0);
});

test("a seller can't cancel while the order is under review, and nothing changes when they try", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await outside(s, o, 6000);
  const before_ = [await order(o.orderId), await db.auditLog.count(), await db.marketNotification.count()];
  for (const i of [0, 1]) await assert.rejects(cancel(s, o, i), (e) => e.code === "under_review" && e.status === 409 && e.message === "This order is under review, so it can't be canceled yet. Contact support.");
  assert.deepEqual([await order(o.orderId), await db.auditLog.count(), await db.marketNotification.count()], before_);
  assert.equal((await refunds(o.orderId)).length, 0);
  await holds.finishReview({ orderId: o.orderId, note: "It was for something else", confirmed: true, by: by() });
  assert.equal((await cancel(s, o)).state, "done");
});

test("releasing a review hold needs the box about paying the seller. Other holds don't", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await outside(s, o, 700);
  const [h] = await openHolds(o);
  const send = (body, as = superAdmin) => api("admin/market/holds", { as, body: { note: "Checked it", ...body } });
  for (const body of [{ action: "release", holdId: h.id }, { action: "release", holdId: h.id, confirmed: false }, { action: "finish_review", orderId: o.orderId }]) {
    const r = await send(body);
    assert.deepEqual([r.code, r.body.code], [400, "confirm_needed"]);
    assert.match(r.body.error, /paid in full.*Stripe Dashboard/);
  }
  assert.equal((await openHolds(o)).length, 1);
  assert.equal((await send({ action: "finish_review", orderId: o.orderId, confirmed: true }, plainAdmin)).code, 403);
  assert.equal((await send({ action: "finish_review", orderId: o.orderId, confirmed: true })).code, 200);
  assert.deepEqual([(await openHolds(o)).length, await note(o)], [0, null]);
  await send({ action: "place", subOrderId: o.sub });
  assert.equal((await send({ action: "release", holdId: (await openHolds(o, "MANUAL"))[0].id })).code, 200);
});

test("releasing the holds for one note leaves the note about a canceled order that still needs its refund", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw refusal("charge_disputed"); };
  assert.equal((await cancel(s, o)).state, "failed");
  s.fault = null;
  // Its own hold, on the canceled part only: the other seller did nothing wrong.
  assert.deepEqual((await openHolds(o)).map((h) => [h.subOrderId, h.refId.slice(0, 4)]), [[o.sub, "mrf_"]]);
  await outside(s, o, 100);
  assert.equal((await note(o)).split("\n").length, 2);
  for (const h of (await openHolds(o)).filter((x) => x.refId.startsWith("ch_"))) await holds.releaseHold({ holdId: h.id, note: "The Dashboard refund is fine", confirmed: true, by: by() });
  assert.match(await note(o), /^The seller canceled part of this order, but the refund didn't go through\. Send it again/);
  // It can't be waved away either. See market-review-holds-db.test.mjs.
  await assert.rejects(holds.finishReview({ orderId: o.orderId, note: "Sent it by hand", confirmed: true, by: by() }), (e) => e.code === "refund_owed");
  assert.match(await note(o), /Send it again/);
});

/** One run is refused by Stripe while another one's refund goes through. */
const refusedMeanwhile = (s, then = async () => {}) => {
  const real = s.gw.createRefund;
  let first = true;
  s.gw.createRefund = async (i) => {
    const out = await real(i);
    if (!first) return out;
    first = false;
    await quiet(() => refund.runRefund({ ...s.gw, listRefunds: async () => ({ data: [], hasMore: false }), createRefund: async () => { throw refusal("resource_missing"); } }, i.metadata.marketRefundId, { resumed: true, by: "system" }));
    await then();
    return out;
  };
};

test("a refund marked as failed that Stripe did make still reaches the ledger", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  refusedMeanwhile(s);
  assert.equal((await giveBack(s, o)).state, "done");
  const [row] = await refunds(o.orderId);
  assert.deepEqual([row.status, row.failure, row.settledAt !== null], ["SUCCEEDED", null, true]);
  assert.deepEqual([await account(o.orderId, "REFUND_CLEARING"), await account(o.orderId, "PAYOUT_CLEARING"), await owed(o.sub)], [-5500, 0, -190]);
  const now = await order(o.orderId);
  assert.deepEqual([now.status, now.payments[0].refundedCents], ["REFUNDED", 5500]);
  assert.equal(await alerts(o, "A marketplace refund went through after all"), 1);
  await commissionAgrees((await line(o)).id, 0);
  await checkLedger(assert, o.orderId);
});

test("Stripe's event books one too, when the run that made it is gone, and clears the note to send it again", { skip }, async () => {
  const s = stripe();
  const o = await paid(s);
  refusedMeanwhile(s, () => { throw timeout(); });
  assert.equal((await cancel(s, o)).state, "waiting");
  assert.equal((await refunds(o.orderId))[0].status, "FAILED");
  assert.match(await note(o), /Send it again/);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0);
  for (let i = 0; i < 2; i++) assert.equal((await event(s, "charge.refunded", charge(o, o.payment.totalCents))).status, 200);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0 - o.payment.totalCents);
  assert.deepEqual([(await refunds(o.orderId))[0].status, await note(o), (await openHolds(o)).length], ["SUCCEEDED", null, 0]);
  assert.equal(await alerts(o, "A marketplace refund went through after all"), 1);
  await checkLedger(assert, o.orderId);
});

test("one that no longer fits goes to an admin, once, instead of into the ledger", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const l = await line(o);
  refusedMeanwhile(s, async () => {
    // Somebody sent it again in the meantime, so there's nothing left for this one.
    await db.marketOrderLine.update({ where: { id: l.id }, data: { refundedCents: l.grossCents - l.discountCents } });
  });
  assert.equal((await giveBack(s, o)).state, "failed");
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0);
  assert.match(await note(o), /that we had marked as failed/);
  for (let i = 0; i < 2; i++) await event(s, "charge.refunded", charge(o, 5500));
  assert.deepEqual([(await openHolds(o)).length, await alerts(o, "A marketplace refund needs sorting out"), (await note(o)).split("\n").length], [1, 1, 1]);
});

test("an outside refund that was reviewed isn't raised again by our own next one, but a new one is", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const l = await line(o);
  await outside(s, o, 700);
  await event(s, "charge.refunded", charge(o, 700));
  assert.equal((await openHolds(o)).length, 1);
  await holds.finishReview({ orderId: o.orderId, note: "Seen it, fine", confirmed: true, by: by() });
  await giveBack(s, o, { lines: [{ lineId: l.id, cents: 1000 }] });
  await event(s, "charge.refunded", charge(o, 1700));
  assert.deepEqual([await note(o), (await openHolds(o)).length, await alerts(o, "A marketplace refund needs sorting out")], [null, 0, 1]);
  await outside(s, o, 300, 2000);
  assert.match(await note(o), /\$10\.00 in all/);
  assert.deepEqual([(await openHolds(o)).length, await alerts(o, "A marketplace refund needs sorting out")], [1, 2]);
});

test("the row a refund adds can't be changed by hand. One an admin added can", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const l = await line(o);
  const m = await mirror(l.id);
  await db.commissionLedger.update({ where: { id: m.id }, data: { status: "PAID", paidAt: new Date() } });
  await giveBack(s, o);
  const [neg] = await negatives(l.id);
  const patch = (id, body) => api("admin/commissions/[id]", { as: superAdmin, id, method: "PATCH", body });
  for (const body of [{ action: "approve" }, { action: "pay" }, { action: "reverse", reason: "Not needed" }, { action: "hold" }]) {
    const r = await patch(neg.id, body);
    assert.deepEqual([r.code, r.body.code], [409, "market_reversal_row"], body.action);
  }
  assert.deepEqual(await db.commissionLedger.findUnique({ where: { id: neg.id } }), neg);
  const byHand = await db.commissionLedger.create({ data: { affiliateId: m.affiliateId, sourceType: "REVERSAL", description: "Book return", grossAmount: "0", commissionAmount: "-1", status: "APPROVED" } });
  assert.equal((await patch(byHand.id, { action: "pay" })).code, 200);
});

test("the Payouts page counts orders waiting for the card fee, and the review dialogs ask first", { skip }, async () => {
  const s = stripe();
  const before_ = (await payout.loadPayoutConsole()).feePendingCount;
  await sold(s, { feePending: true });
  assert.equal((await payout.loadPayoutConsole()).feePendingCount, before_ + 1);
  // The dialogs only render when open, so open them by hand.
  const views = { ...base, react: { ...React, default: React, useState: (v) => React.useState(v === false ? true : v) } };
  const { FinishReview, ReleaseHold } = loadServer("src/components/admin/market/HoldControls.tsx", views);
  const html = (el, props) => renderToStaticMarkup(React.createElement(el, { onDone() {}, ...props }));
  assert.match(html(FinishReview, { orderId: "o" }), /review-warning.*paid in full.*review-confirm/s);
  assert.match(html(ReleaseHold, { hold: { id: "h", reason: "SELLER_REVIEW" } }), /review-confirm/);
  assert.doesNotMatch(html(ReleaseHold, { hold: { id: "h", reason: "MANUAL" } }), /review-confirm/);
});
