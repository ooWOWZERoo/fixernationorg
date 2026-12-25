// Refunds, reversals and seller cancellations (SP-M3d-1) against a real, throwaway Postgres.
// See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails, variant } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import {
  account, api, audits, base, by, checkLedger, code, db, event, finalize, giveBack, holds, order, owed, paid, pay, plainAdmin, prepare, quiet, refund, refunds, refusal, reversals, rnd, shop, sim, site, skip, sold, stripe,
  superAdmin, sweep, timeout, transfers, user,
} from "./_market-money.mjs";

before(prepare);
after(disconnect);
const line = async (o, i = 0) => (await db.marketOrderLine.findMany({ where: { subOrderId: o.sub }, orderBy: { id: "asc" } }))[i];
const commission = async (orderId) => 0 - (await account(orderId, "COMMISSION_PAYABLE"));
const mirror = async (o) => db.commissionLedger.findFirst({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: (await line(o)).id } });
const example = async (s, opts = {}) => sold(s, { promoCode: await code(500, "0.05"), ...opts });
const cancel = (s, o, over = {}) => quiet(() => refund.cancelSubOrder({ subOrderId: o.sub, sellerId: o.seller.id, reason: "It broke in the workshop", by: { actor: { id: o.owner.id, email: o.owner.email } }, ...over }, async () => s.gw));
const dispute = (o) => db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: o.sub, reason: "CHARGEBACK", refId: "dp_" + rnd(), note: "Disputed", by: "system", now: new Date() }));
/** Every account back where it was before the sale, apart from what the card fee and its payer leave. */
const cleared = async (o, { sellerOwes, weCarry }) => {
  assert.equal(await owed(o.sub), 0 - sellerOwes);
  assert.equal(await account(o.orderId, "PROCESSING_EXPENSE"), weCarry);
  for (const name of ["PLATFORM_REVENUE", "TAX_PAYABLE", "DISCOUNT_EXPENSE", "COMMISSION_PAYABLE"]) assert.equal(await account(o.orderId, name), 0, name);
};

test("the worked example, refunded in full after the payout: 5,500 back, 5,060 reversed, 250 commission, 190 owed", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  assert.equal(await commission(o.orderId), 250);
  assert.equal((await pay(s, o.sub)).sentCents, 5060);
  const r = await giveBack(s, o);
  assert.equal(r.state, "done");
  assert.deepEqual([r.preview.amountCents, r.preview.sellerCardFeeCents, r.preview.ourCardFeeCents, r.preview.commissionCents, r.preview.parts[0].takeBackCents, r.preview.parts[0].willOweCents], [5500, 190, 0, 250, 5060, 190]);
  const [{ input }] = s.made("createRefund");
  assert.deepEqual([input.paymentIntentId, input.amountCents, input.metadata.marketRefundId], [o.payment.stripePaymentIntentId, 5500, r.refundId]);
  assert.deepEqual((await reversals(o.sub)).map((x) => [x.amountCents, x.status]), [[5060, "SENT"]]);
  await cleared(o, { sellerOwes: 190, weCarry: 0 });
  assert.equal((await mirror(o)).status, "REVERSED");
  const after_ = await order(o.orderId);
  assert.deepEqual([after_.status, after_.subOrders[0].status, after_.payments[0].refundedCents], ["REFUNDED", "REFUNDED", 5500]);
  assert.equal((await audits(r.refundId, "market.refund.started")).length, 1);
  assert.equal((await audits(r.refundId, "market.refund.sent")).length, 1);
  assert.equal(await account(o.orderId, "PLATFORM_CASH") + (await account(o.orderId, "REFUND_CLEARING")) + (await account(o.orderId, "PAYOUT_CLEARING")), -190);
  await checkLedger(assert, o.orderId);
});

test("with the waiver the seller owes nothing and we carry the 190", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  const r = await giveBack(s, o, { waive: true });
  assert.deepEqual([r.state, r.preview.sellerCardFeeCents, r.preview.ourCardFeeCents, r.preview.parts[0].willOweCents], ["done", 0, 190, 0]);
  await cleared(o, { sellerOwes: 0, weCarry: 190 });
  assert.equal((await reversals(o.sub))[0].amountCents, 5060);
  assert.equal((await refunds(o.orderId))[0].waivedCents, 190);
  assert.equal((await audits(r.refundId, "market.refund.processing_waived")).length, 1);
  await checkLedger(assert, o.orderId);
});

test("three partial refunds end up the same as one, to the cent", { skip }, async () => {
  const s = stripe();
  const [whole, pieces] = [await example(s), await example(s)];
  for (const o of [whole, pieces]) await pay(s, o.sub);
  await giveBack(s, whole);
  const l = await line(pieces);
  const goods = l.grossCents - l.discountCents;
  const ship = 5500 - goods;
  await giveBack(s, pieces, { lines: [{ lineId: l.id, cents: 1111 }], shipping: [{ subOrderId: pieces.sub, cents: 333 }] });
  assert.deepEqual([(await order(pieces.orderId)).status, (await order(pieces.orderId)).subOrders[0].status], ["PARTIALLY_REFUNDED", "COMPLETED"]);
  const part = await mirror(pieces);
  assert.equal(part.status, "APPROVED");
  assert.equal(Math.round(Number(part.commissionAmount) * 100), await commission(pieces.orderId));
  assert.match(part.notes, /taken back/);
  await giveBack(s, pieces, { lines: [{ lineId: l.id, cents: 2222 }] });
  await giveBack(s, pieces, { lines: [{ lineId: l.id, cents: goods - 3333 }], shipping: [{ subOrderId: pieces.sub, cents: ship - 333 }] });
  for (const name of ["SELLER_PAYABLE", "PLATFORM_REVENUE", "TAX_PAYABLE", "DISCOUNT_EXPENSE", "COMMISSION_PAYABLE", "REFUND_CLEARING", "PAYOUT_CLEARING"]) assert.equal(await account(pieces.orderId, name), await account(whole.orderId, name), name);
  await cleared(pieces, { sellerOwes: 190, weCarry: 0 });
  assert.equal((await order(pieces.orderId)).status, "REFUNDED");
  await assert.rejects(giveBack(s, pieces, { lines: [{ lineId: l.id, cents: 1 }] }), (e) => e.code === "refund_too_much");
  await checkLedger(assert, whole.orderId, pieces.orderId);
});

test("before the payout a refund only lowers what's owed, and the seller is paid the rest", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const l = await line(o);
  await giveBack(s, o, { lines: [{ lineId: l.id, cents: 1000 }] });
  const left = await owed(o.sub);
  assert.ok(left > 0 && left < 5060);
  assert.equal((await reversals(o.sub)).length, 0);
  assert.equal((await pay(s, o.sub)).sentCents, left);
  await checkLedger(assert, o.orderId);
  const p = await example(s);
  await giveBack(s, p);
  await cleared(p, { sellerOwes: 190, weCarry: 0 });
  assert.equal((await pay(s, p.sub)).reason, "wrong_status");
  assert.equal((await transfers(p.sub)).length, 0);
});

test("when money can't be taken back the seller owes it, and the next payout covers it", { skip }, async () => {
  const s = stripe();
  const sh = await shop();
  const o = await example(s, { shops: [sh] });
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw refusal("balance_insufficient"); };
  assert.equal((await giveBack(s, o)).state, "done");
  assert.equal((await reversals(o.sub))[0].status, "FAILED");
  assert.equal(await owed(o.sub), -5250);
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A seller owes us money", link: "/admin/market/orders/" + o.orderId } }), 1);
  s.fault = null;
  const next = await sold(s, { shops: [sh], items: [[{ priceCents: 20_000 }, 1]] });
  const earned = await owed(next.sub);
  assert.deepEqual(await pay(s, next.sub), { state: "paid", reason: null, sentCents: earned - 5250, offsetCents: 5250 });
  assert.equal(await owed(o.sub), 0);
  await checkLedger(assert, o.orderId, next.orderId);
});

test("a refund Stripe made just before we crashed is found by our id a day later, not made again", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  s.fault = ({ when }) => { if (when === "after") throw timeout(); };
  const r = await giveBack(s, o);
  assert.equal(r.state, "waiting");
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0);
  assert.equal((await pay(s, o.sub)).state, "skipped");
  await assert.rejects(giveBack(s, o, { expectedCents: 5500 }), (e) => e.code === "refund_running");
  await db.$executeRaw`UPDATE "MarketRefund" SET "createdAt" = NOW() - INTERVAL '30 hours' WHERE "id" = ${r.refundId}`;
  // The refund is found, then the same thing happens to the reversal.
  await sweep(s);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -5500);
  assert.equal((await reversals(o.sub))[0].status, "PENDING");
  s.fault = null;
  await sweep(s);
  assert.equal(s.made("createRefund").length, 1);
  assert.equal(s.made("createTransferReversal").length, 1);
  await cleared(o, { sellerOwes: 190, weCarry: 0 });
  assert.ok((await refunds(o.orderId))[0].settledAt);
  await checkLedger(assert, o.orderId);
});

test("a refund Stripe turns down leaves nothing behind, and can be tried again", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  s.fault = ({ name }) => { if (name === "createRefund") throw refusal("insufficient_funds"); };
  const r = await giveBack(s, o);
  assert.equal(r.state, "failed");
  assert.match(r.failure, /enough money/);
  const now = await order(o.orderId);
  assert.deepEqual([now.status, now.payments[0].refundedCents, now.subOrders[0].shippingRefundedCents, now.subOrders[0].lines[0].refundedCents], ["PAID", 0, 0, 0]);
  s.fault = null;
  assert.equal((await giveBack(s, o)).state, "done");
});

test("sending the same form twice, even at once, refunds once", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  const l = await line(o);
  const same = { lines: [{ lineId: l.id, cents: 1000 }], nonce: "same-" + rnd() };
  await Promise.all([1, 2, 3].map(() => giveBack(s, o, { ...same, expectedCents: 1000 })));
  assert.equal((await refunds(o.orderId)).length, 1);
  assert.equal((await reversals(o.sub)).length, 1);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -1000);
  await assert.rejects(giveBack(s, o, { ...same, lines: [{ lineId: l.id, cents: 900 }], expectedCents: 900 }), (e) => e.code === "refund_changed");
  await checkLedger(assert, o.orderId);
});

test("different refunds of the same line at the same time can't give back more than was paid", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  const all = await Promise.allSettled([1, 2, 3, 4].map(() => giveBack(s, o, { expectedCents: 5500 })));
  assert.equal(all.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of all.filter((x) => x.status === "rejected")) assert.ok(["refund_running", "refund_too_much", "refund_changed", "nothing_to_refund"].includes(r.reason.code), String(r.reason));
  assert.equal(s.made("createRefund").length, 1);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -5500);
  assert.equal((await order(o.orderId)).payments[0].refundedCents, 5500);
  await checkLedger(assert, o.orderId);
});

test("when Stripe won't let us look, a refund or reversal that may exist is never written off", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  const { listRefunds, listTransferReversals } = s.gw;
  const no = async () => { throw refusal("resource_missing"); };
  s.fault = ({ when }) => { if (when === "after") throw timeout(); };
  await giveBack(s, o);
  s.gw.listRefunds = no;
  await sweep(s);
  assert.equal((await refunds(o.orderId))[0].status, "PENDING");
  s.gw.listRefunds = listRefunds;
  await sweep(s);
  s.gw.listTransferReversals = no;
  await sweep(s);
  assert.equal((await reversals(o.sub))[0].status, "PENDING");
  assert.equal((await refunds(o.orderId))[0].settledAt, null);
  s.gw.listTransferReversals = listTransferReversals;
  s.fault = null;
  await sweep(s);
  await cleared(o, { sellerOwes: 190, weCarry: 0 });
  assert.deepEqual([s.made("createRefund").length, s.made("createTransferReversal").length], [1, 1]);
});

test("when only some of it can be taken back, the rest is owed", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  const { createTransferReversal } = s.gw;
  s.gw.createTransferReversal = (i) => createTransferReversal({ ...i, amountCents: 3000 });
  assert.equal((await giveBack(s, o)).state, "done");
  assert.deepEqual((await reversals(o.sub)).map((x) => [x.amountCents, x.status]), [[3000, "SENT"]]);
  assert.equal((await transfers(o.sub))[0].reversedCents, 3000);
  assert.equal(await owed(o.sub), -2250);
  await checkLedger(assert, o.orderId);
});

test("no refund during a dispute, and one that hadn't gone out yet is dropped", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  s.fault = ({ when }) => { if (when === "before") throw timeout(); };
  const r = await giveBack(s, o);
  assert.equal(r.state, "waiting");
  await dispute(o);
  s.fault = null;
  await db.$executeRaw`UPDATE "MarketRefund" SET "createdAt" = NOW() - INTERVAL '30 hours' WHERE "id" = ${r.refundId}`;
  await sweep(s);
  assert.equal((await refunds(o.orderId))[0].status, "FAILED");
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A marketplace refund failed", link: "/admin/market/orders/" + o.orderId } }), 1);
  await assert.rejects(giveBack(s, o, { expectedCents: 5500 }), (e) => e.code === "chargeback_open");
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), 0);
  const p = await paid(s);
  await dispute(p);
  await assert.rejects(cancel(s, p), (e) => e.code === "chargeback_open");
  assert.equal((await order(p.orderId)).subOrders[0].status, "PAID");
});

test("Stripe's event about our own refund changes nothing. One made elsewhere is still flagged", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const l = await line(o);
  await giveBack(s, o, { lines: [{ lineId: l.id, cents: 1000 }] });
  const charge = (amount_refunded) => ({ id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded });
  assert.equal((await event(s, "charge.refunded", charge(1000))).status, 200);
  assert.equal((await order(o.orderId)).reviewReason, null);
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: o.sub } }), 0);
  await s.gw.createRefund({ paymentIntentId: o.payment.stripePaymentIntentId, amountCents: 700, idempotencyKey: "mkt-refund-outside" + rnd() });
  assert.equal((await event(s, "charge.refunded", charge(1700))).status, 200);
  assert.match((await order(o.orderId)).reviewReason, /\$7\.00 in all/);
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: o.sub, reason: "SELLER_REVIEW" } }), 1);
});

test("the event can beat our own record of the refund, and it still isn't taken for somebody else's", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  s.fault = ({ when }) => { if (when === "after") throw timeout(); };
  assert.equal((await giveBack(s, o)).state, "waiting");
  s.fault = null;
  await event(s, "charge.refunded", { id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded: 5500 });
  assert.equal((await order(o.orderId)).reviewReason, null);
});

test("a refund the bank sends back is marked failed, once, and the ledger waits for a person", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const r = await giveBack(s, o);
  const [row] = await refunds(o.orderId);
  const failed = { id: row.stripeRefundId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: 5500, metadata: { marketRefundId: r.refundId } };
  for (let i = 0; i < 2; i++) assert.equal((await event(s, "refund.failed", failed)).status, 200);
  assert.equal((await refunds(o.orderId))[0].status, "FAILED");
  assert.match((await order(o.orderId)).reviewReason, /didn't reach the buyer/);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -5500);
  assert.equal((await audits(r.refundId, "market.refund.failed")).length, 1);
  // Stripe's list now calls it failed, and the event from before that turns up late.
  const { listRefunds } = s.gw;
  s.gw.listRefunds = async (i) => { const p = await listRefunds(i); return { ...p, data: p.data.map((x) => ({ ...x, status: "failed" })) }; };
  await event(s, "charge.refunded", { id: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, transfer_group: null, amount_refunded: 5500 });
  assert.doesNotMatch((await order(o.orderId)).reviewReason, /Dashboard/);
});

test("a refund the bank is still working on is checked again by the daily run", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const { createRefund, listRefunds } = s.gw;
  s.gw.createRefund = async (i) => ({ ...(await createRefund(i)), status: "pending" });
  assert.equal((await giveBack(s, o)).state, "done");
  assert.equal((await refunds(o.orderId))[0].status, "PROCESSING");
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -5500);
  s.gw.listRefunds = listRefunds;
  await sweep(s);
  assert.equal((await refunds(o.orderId))[0].status, "SUCCEEDED");
});

test("a waiver waits for Stripe's fee, and the refund finishes once it's known", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { promoCode: await code(500, "0.05"), feePending: true });
  const r = await giveBack(s, o, { waive: true });
  assert.deepEqual([r.state, r.preview.sellerCardFeeCents, r.preview.ourCardFeeCents], ["finishing", 0, null]);
  assert.equal(await account(o.orderId, "REFUND_CLEARING"), -5500);
  await sim.reportSimulatedFee(s.store, o.payment.stripePaymentIntentId);
  await sweep(s);
  assert.ok((await refunds(o.orderId))[0].settledAt);
  await cleared(o, { sellerOwes: 0, weCarry: 190 });
});

test("a commission that was already paid keeps its row, and a negative one takes it back", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const m = await mirror(o);
  await db.commissionLedger.update({ where: { id: m.id }, data: { status: "PAID", paidAt: new Date() } });
  const r = await giveBack(s, o);
  assert.equal((await mirror(o)).status, "PAID");
  const neg = await db.commissionLedger.findMany({ where: { sourceType: "REVERSAL", affiliateId: m.affiliateId } });
  assert.deepEqual(neg.map((n) => [Number(n.commissionAmount), n.status, n.sourceRef]), [[-2.5, "APPROVED", (await line(o)).id + ":" + r.refundId]]);
  assert.equal(await commission(o.orderId), 0);
});

test("a commission an admin already reversed isn't taken back twice", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  const { changeMarketCommission } = loadServer("src/lib/market/commission.ts", { "@/lib/db": { db } });
  await db.$transaction(async (tx) => changeMarketCommission(tx, (await mirror(o)).id, "reverse", { status: "REVERSED", reversedAt: new Date() }, by().actor));
  await giveBack(s, o);
  await cleared(o, { sellerOwes: 190, weCarry: 0 });
});

test("the seller cancels before shipping: only their part is refunded, stock returns, the buyer gets one email", { skip }, async () => {
  const s = stripe();
  const [a, b] = [await shop(), await shop()];
  const o = await paid(s, { shops: [a, b], items: [[{ stockQty: 5 }, 2]] });
  const [mine] = o.variants;
  assert.equal((await variant(mine)).stockQty, 3);
  mails.length = 0;
  const r = await cancel(s, o);
  assert.equal(r.state, "done");
  const now = await order(o.orderId);
  const part = (id) => now.subOrders.find((x) => x.id === id);
  assert.deepEqual([now.status, part(o.sub).status, part(o.subs[1].id).status], ["PARTIALLY_REFUNDED", "CANCELED", "PAID"]);
  assert.equal(part(o.sub).canceledBy, a.owner.id);
  assert.equal((await variant(mine)).stockQty, 5);
  const [row] = await refunds(o.orderId);
  assert.deepEqual([row.amountCents, row.shippingCents, row.subOrderId], [11_000, 1000, o.sub]);
  assert.ok((await owed(o.sub)) < 0, "the seller carries the card fee");
  assert.deepEqual(mails.map((m) => m.subject), ["[Simulated] Your Fixer Market order was canceled"]);
  assert.match(mails[0].text, /\$110\.00/);
  assert.equal((await audits(o.sub, "market.suborder.canceled")).length, 1);
  // Again changes nothing.
  assert.equal((await cancel(s, o)).refundId, r.refundId);
  assert.equal((await variant(mine)).stockQty, 5);
  assert.equal(s.made("createRefund").length, 1);
  await assert.rejects(cancel(s, { ...o, seller: b.seller }), (e) => e.status === 404);
  await checkLedger(assert, o.orderId);
});

test("a shipped order can't be canceled by the seller", { skip }, async () => {
  const s = stripe();
  const o = await paid(s);
  await db.marketSubOrder.update({ where: { id: o.sub }, data: { status: "SHIPPED", acceptedAt: new Date(), shippedAt: new Date(), carrier: "UPS", trackingNumber: "1Z999" } });
  await assert.rejects(cancel(s, o), (e) => e.code === "wrong_status");
  assert.equal((await refunds(o.orderId)).length, 0);
});

test("a canceled order whose refund is refused stays canceled, and lands in front of an admin", { skip }, async () => {
  const s = stripe();
  const o = await paid(s);
  s.fault = ({ name }) => { if (name === "createRefund") throw refusal("charge_already_refunded"); };
  assert.equal((await cancel(s, o)).state, "failed");
  const now = await order(o.orderId);
  assert.equal(now.subOrders[0].status, "CANCELED");
  assert.match(now.reviewReason, /refund didn't go through/);
  s.fault = null;
  assert.equal((await giveBack(s, o)).state, "done");
  assert.deepEqual([(await order(o.orderId)).status, (await order(o.orderId)).subOrders[0].status], ["REFUNDED", "CANCELED"]);
});

test("a payment that came too late can be refunded, and the order then says so", { skip }, async () => {
  const s = stripe();
  const { start } = await import("./_market-db.mjs");
  const sh = await shop();
  const who = await user();
  const { orderId } = await start(who, [[await sh.listing(), 1]], s.gw);
  const o = await order(orderId);
  await db.marketPayment.updateMany({ where: { orderId }, data: { status: "EXPIRED" } });
  await db.marketOrder.update({ where: { id: orderId }, data: { status: "EXPIRED" } });
  await db.marketSubOrder.updateMany({ where: { orderId }, data: { status: "CANCELED" } });
  const sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(s.store, { sessionId, transferGroup: o.transferGroup, evenIfEnded: true });
  assert.equal((await quiet(() => finalize(s.gw, sessionId))).state, "late");
  const late = { orderId, sub: o.subOrders[0].id };
  const l = await line(late);
  await giveBack(s, late, { lines: [{ lineId: l.id, cents: 1000 }], waive: true });
  assert.equal((await order(orderId)).status, "EXPIRED");
  await giveBack(s, late, { waive: true });
  assert.equal((await order(orderId)).status, "REFUNDED");
  assert.equal(await owed(late.sub), 0);
  assert.equal(await db.notification.count({ where: { userId: sh.owner.id, type: "MARKET_ORDER_REFUNDED" } }), 0);
  await checkLedger(assert, orderId);
});

test("a refund in the wrong Stripe mode is refused before anything is saved", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await assert.rejects(giveBack({ gw: { ...s.gw, kind: "live" } }, o), (e) => e.code === "wrong_stripe_mode");
  assert.equal((await refunds(o.orderId)).length, 0);
});

test("two sellers: each gives back their own share, and only the refunded one changes", { skip }, async () => {
  const s = stripe();
  const o = await sold(s, { shops: [await shop(), await shop()], promoCode: await code(777, "0.05") });
  for (const x of o.subs) await pay(s, x.id);
  await giveBack(s, o, { parts: [o.sub] });
  assert.deepEqual([(await reversals(o.sub)).length, (await reversals(o.subs[1].id)).length], [1, 0]);
  assert.equal(await owed(o.subs[1].id), 0);
  assert.equal((await order(o.orderId)).status, "PARTIALLY_REFUNDED");
  await giveBack(s, o);
  for (const name of ["PLATFORM_REVENUE", "DISCOUNT_EXPENSE", "COMMISSION_PAYABLE", "TAX_PAYABLE"]) assert.equal(await account(o.orderId, name), 0, name);
  await checkLedger(assert, o.orderId);
});
test("only a Super Admin can look at or send a refund, and it works with the marketplace off", { skip }, async () => {
  const s = stripe();
  site.gw = s.gw;
  const o = await example(s);
  const l = await line(o);
  const route = "admin/market/orders/[id]/refund";
  const ask = { action: "preview", lines: [{ lineId: l.id, cents: 1000 }], shipping: [], waive: false };
  const send = { ...ask, action: "send", reason: "It arrived broken", waiverReason: null, nonce: "form-" + rnd(), expectedCents: 1000 };
  delete send.waive;
  for (const as of [null, await user(), plainAdmin, o.owner]) for (const body of [ask, send]) assert.equal((await api(route, { as, id: o.orderId, body })).code, 403);
  assert.equal((await refunds(o.orderId)).length, 0);
  const seen = await api(route, { as: superAdmin, id: o.orderId, body: ask });
  assert.deepEqual([seen.code, seen.body.preview.amountCents], [200, 1000]);
  assert.equal((await api(route, { as: superAdmin, id: o.orderId, body: { ...send, reason: "no" } })).code, 400);
  assert.equal((await api(route, { as: superAdmin, id: o.orderId, body: { ...send, waiverReason: "" } })).code, 400);
  assert.equal((await api(route, { as: superAdmin, id: o.orderId, body: { ...send, expectedCents: 999 } })).code, 409);
  assert.equal((await api(route, { as: superAdmin, id: o.orderId, body: { ...send, lines: [{ lineId: l.id, cents: 10.5 }] } })).code, 400);
  assert.equal((await refunds(o.orderId)).length, 0);
  const sent = await api(route, { as: superAdmin, id: o.orderId, body: send });
  assert.deepEqual([sent.code, sent.body.refund.state], [200, "done"]);
  const again = await api(route, { as: superAdmin, id: o.orderId, body: { action: "finish", refundId: sent.body.refund.refundId } });
  assert.deepEqual([again.code, again.body.refund.state], [200, "done"]);
  const other = await paid(s);
  assert.equal((await api(route, { as: superAdmin, id: other.orderId, body: { action: "finish", refundId: sent.body.refund.refundId } })).code, 404);
  site.gw = null;
});

test("managers and owners can cancel, other people can't", { skip }, async () => {
  const s = stripe();
  site.gw = s.gw;
  const o = await paid(s);
  const staff = await user();
  const manager = await user();
  await db.sellerMember.createMany({ data: [{ sellerId: o.seller.id, userId: staff.id, role: "STAFF" }, { sellerId: o.seller.id, userId: manager.id, role: "MANAGER" }] });
  const call = (as, body = { reason: "We ran out of wax" }) => api("market/seller/orders/[id]/cancel", { as, id: o.sub, body });
  const codes = [];
  for (const as of [null, await user(), staff]) codes.push((await call(as)).code);
  assert.ok(codes.every((c) => c >= 401 && c <= 404), codes.join());
  assert.equal((await call(manager, { reason: "" })).code, 400);
  assert.equal((await order(o.orderId)).subOrders[0].status, "PAID");
  assert.deepEqual([(await call(manager)).code, (await order(o.orderId)).subOrders[0].status], [200, "CANCELED"]);
  site.gw = null;
});

test("each person sees the refund in their own words, and only a Super Admin gets the form", { skip }, async () => {
  const s = stripe();
  const o = await example(s);
  await pay(s, o.sub);
  await giveBack(s, o, { lines: [{ lineId: (await line(o)).id, cents: 1000 }], waive: true });
  const views = {
    ...base, "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null }, "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
  };
  const { loadAdminOrder, loadBuyerOrder } = loadServer("src/lib/market/order-views.ts", views);
  const { loadSellerOrder } = loadServer("src/lib/market/seller-orders.ts", views);
  const json = (v) => JSON.parse(JSON.stringify(v));
  const html = (file, name, props) => renderToStaticMarkup(React.createElement(loadServer(file, views)[name], props));
  const adminOrder = json(await loadAdminOrder(o.orderId));
  const panel = (isSuper) => html("src/components/admin/market/RefundPanel.tsx", "RefundPanel", { order: adminOrder, url: "/x", isSuper, reload() {} });
  assert.match(panel(true), /refund-form/);
  assert.match(panel(true), /was taken back from the seller/);
  assert.match(panel(true), /Card fee on us/);
  assert.doesNotMatch(panel(false), /refund-form/);
  const buyerPage = html("src/pages/account/market-orders/[id].tsx", "default", { order: json(await loadBuyerOrder(o.orderId, (await order(o.orderId)).buyerId)), returned: false, checked: true, canSimulate: false });
  assert.match(buyerPage, /Part of this order was refunded/);
  assert.match(buyerPage, /\$10\.00/);
  assert.doesNotMatch(buyerPage, /arrived broken|Our mistake|card fee|commission|waive/i);
  const fresh = await paid(s);
  const seller = async (id) => html("src/pages/account/seller/orders/[id].tsx", "default", { order: json(await loadSellerOrder(id, fresh.owner.id)), cases: [] });
  assert.match(await seller(fresh.sub), /cancel-order/);
  await cancel(s, fresh);
  const canceled = await seller(fresh.sub);
  assert.doesNotMatch(canceled, /cancel-order|ship-form/);
  assert.match(canceled, /You canceled this order/);
});
