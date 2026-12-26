// Bank disputes (SP-M5d) against a real, throwaway Postgres and the simulated Stripe. See _market-db.mjs for how to run it.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import {
  DAY, account, api, audits, base, buyer, by, checkLedger, code as affiliateCode, db, event, giveBack, holds, owed, paid, pay, payout, plainAdmin, prepare, quiet, refunds, refusal, reversals, rnd, shop, sim, site, skip, sold, stripe, superAdmin, timeout, transfers, user,
} from "./_market-money.mjs";

const POLICY = { "disputes.lossBearer": "seller_goods_platform_fraud", "disputes.reversalTiming": "after_loss_or_accept", "disputes.sellerEvidenceHours": "72", "disputes.submitBufferHours": "48" };
const HOUR = 3_600_000;
const SECRET = "The tracking shows it was left at 12 Hidden Lane";
let lib, acts, views, fraud, check, s;

const policy = async (over = {}) => { for (const [k, value] of Object.entries({ ...POLICY, ...over })) { const key = "market.policy." + k; if (value === null) await db.setting.deleteMany({ where: { key } }); else await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } }); } };
const clean = () => db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } });
before(async () => {
  await prepare();
  if (skip) return;
  lib = loadServer("src/lib/market/chargebacks.ts", base);
  acts = loadServer("src/lib/market/chargeback-actions.ts", base);
  views = loadServer("src/lib/market/chargeback-views.ts", base);
  fraud = loadServer("src/lib/market/fraud-warnings.ts", base);
  check = loadServer("src/lib/market/chargeback-check.ts", base);
  // Disputes an earlier run left behind belong to a Stripe that's gone.
  await db.marketChargeback.updateMany({ data: { stripeStatus: "warning_closed", closedAt: new Date(), attention: null, evidenceSubmittedAt: new Date() } });
});
beforeEach(async () => { if (skip) return; await clean(); await policy(); s = stripe(); site.gw = s.gw; });
after(async () => { if (!skip) await clean(); await disconnect(); });

const gw = async () => s.gw;
const code = (want) => (err) => { assert.equal(err.code, want, err.message); return true; };
const get = (id) => db.marketChargeback.findUniqueOrThrow({ where: { id }, include: { allocations: { orderBy: { subOrderId: "asc" } } } });
const heldBy = async (sub, reason = "CHARGEBACK") => db.marketPayoutHold.count({ where: { subOrderId: sub, reason, releasedAt: null } });
const tell = (o, disputeId, type = "charge.dispute.updated") => event(s, type, { id: disputeId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId });
/** The buyer's bank disputes the payment and Stripe tells us. */
async function dispute(o, opts = {}) {
  const d = await sim.openSimulatedDispute(s.store, { chargeId: o.payment.stripeChargeId, seed: rnd(), ...opts });
  assert.equal((await tell(o, d.id, "charge.dispute.created")).status, 200);
  const row = await db.marketChargeback.findUniqueOrThrow({ where: { stripeDisputeId: d.id } });
  return { id: row.id, dp: d.id };
}
const decide = async (o, d, what, type = "charge.dispute.closed") => { await sim.decideSimulatedDispute(s.store, d.dp, what); assert.equal((await tell(o, d.dp, type)).status, 200); };
const sync = (d) => quiet(() => lib.syncChargeback(s.gw, d.dp));
/** Our cash on the dispute is what the simulated Stripe says moved. Every journal adds up to zero, and the clearing account is empty once it's over. */
async function agrees(o, d, { over = true } = {}) {
  await checkLedger(assert, o.orderId);
  const txns = await s.gw.retrieveBalanceTransactionsForDispute(d.dp);
  const cash = await db.marketLedgerEntry.aggregate({ where: { stripeRef: d.dp, account: "PLATFORM_CASH" }, _sum: { amountCents: true } });
  assert.equal(cash._sum.amountCents ?? 0, txns.reduce((n, t) => n + t.netCents, 0));
  if (over) assert.equal(await account(o.orderId, "DISPUTE_CLEARING"), 0);
}
const bodies = (rows) => JSON.stringify(rows);
const save = (d, fields, version = 0) => quiet(() => acts.saveEvidence({ id: d.id, fields, version, by: by() }, gw));
const submit = (d, version, over = {}) => quiet(() => acts.submitEvidence({ id: d.id, expectedCents: 6000, version, by: by(), ...over }, gw));
const accept = (d, over = {}) => quiet(() => acts.acceptLoss({ id: d.id, expectedCents: 6000, by: by(), ...over }, gw));

test("a dispute holds the payout, books the bank's money and tells everybody once, however often and in whatever order Stripe says it", { skip }, async () => {
  const o = await sold(s);
  mails.length = 0;
  const d = await dispute(o);
  for (const type of ["charge.dispute.created", "charge.dispute.funds_withdrawn", "charge.dispute.updated"]) assert.equal((await tell(o, d.dp, type)).status, 200);
  const c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.amountCents, c.withdrawnCents, c.feeCents, c.isInquiry, c.attention], ["needs_response", 6000, 6000, 1500, false, null]);
  assert.deepEqual(c.allocations.map((a) => [a.subOrderId, a.amountCents, a.sellerShareCents]), [[o.sub, 6000, 6000]]);
  assert.deepEqual([await heldBy(o.sub), (await pay(s, o.sub)).state !== "paid", s.made("createTransfer").length], [1, true, 0]);
  assert.equal((await audits(d.id, "market.chargeback.opened")).length, 1);
  assert.deepEqual([await account(o.orderId, "DISPUTE_CLEARING"), await account(o.orderId, "DISPUTE_EXPENSE"), await owed(o.sub)], [6000, 1500, 5046]);
  const told = async (userId) => db.notification.count({ where: { userId, type: "MARKET_CHARGEBACK", link: { contains: d.id } } });
  assert.deepEqual([await told(o.owner.id), await told(superAdmin.id)], [1, 1]);
  assert.equal(mails.filter((m) => m.to === o.owner.email && m.text.includes(d.id)).length, 1);
  assert.ok(!bodies(mails).includes(buyer.email));
  assert.ok(c.sellerDueAt < c.evidenceDueAt);
  await agrees(o, d, { over: false });

  // The bank decides, and "closed" arrives before a late "updated".
  await decide(o, d, "lose");
  for (const type of ["charge.dispute.updated", "charge.dispute.created", "charge.dispute.closed"]) assert.equal((await tell(o, d.dp, type)).status, 200);
  const after = await get(d.id);
  assert.ok(after.lostAt && after.closedAt && after.recoveredAt);
  assert.equal((await audits(d.id, "market.chargeback.lost")).length, 1);
  assert.deepEqual([await heldBy(o.sub), await owed(o.sub), await account(o.orderId, "TAX_PAYABLE")], [0, 5046 - 6000, 0]);
  await agrees(o, d);
});

test("the first thing we hear is that it's lost: it's booked all the same", { skip }, async () => {
  const o = await sold(s);
  const dp = (await sim.openSimulatedDispute(s.store, { chargeId: o.payment.stripeChargeId, seed: rnd() })).id;
  await sim.decideSimulatedDispute(s.store, dp, "lose");
  assert.equal((await tell(o, dp, "charge.dispute.closed")).status, 200);
  const c = await db.marketChargeback.findUniqueOrThrow({ where: { stripeDisputeId: dp } });
  assert.ok(c.lostAt);
  assert.deepEqual([await owed(o.sub), await heldBy(o.sub)], [-954, 0]);
  await agrees(o, { dp });
});

test("lost after the payout: what we sent is taken back once, the rest stays owed, and sales tax isn't touched", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  // As if 5.00 of the payment had been tax.
  const ledger = loadServer("src/lib/market/ledger.ts", base);
  await ledger.postJournal({ journalId: "test:" + rnd(), simulated: true, entries: [{ account: "TAX_PAYABLE", amountCents: -500, type: "ADJUSTMENT", orderId: o.orderId }, { account: "PLATFORM_REVENUE", amountCents: 500, type: "ADJUSTMENT", orderId: o.orderId }] }, { actor: "system" });
  const d = await dispute(o);
  assert.equal(s.made("createTransferReversal").length, 0, "nothing is taken back while it's open");
  await decide(o, d, "lose");
  assert.deepEqual((await reversals(o.sub)).map((r) => [r.amountCents, r.status, r.chargebackId, r.refundId]), [[5046, "SENT", d.id, null]]);
  assert.equal(s.made("createTransferReversal").length, 1);
  assert.deepEqual([await owed(o.sub), await account(o.orderId, "TAX_PAYABLE"), (await transfers(o.sub))[0].reversedCents], [-954, -500, 5046]);
  const [lost] = await audits(d.id, "market.chargeback.lost");
  assert.deepEqual([lost.metadata.lossCents, lost.metadata.sellerCents, lost.metadata.platformCents], [6000, 6000, 0]);
  const [back] = await audits(d.id, "market.chargeback.recovered");
  assert.deepEqual([back.metadata.sellerCents, back.metadata.reversedCents], [6000, 5046]);
  await sync(d);
  assert.equal(s.made("createTransferReversal").length, 1);
  await agrees(o, d);
});

test("the reserve goes first, then what we sent, then the next payout", { skip }, async () => {
  await policy({ "reserves.newSellerBps": "1000", "reserves.releaseDays": "90" });
  const sh = await shop();
  await db.commercialTerms.create({ data: { scope: "SELLER", scopeRef: sh.seller.id, version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", reserveBps: 1000, reserveReleaseDays: 90 } });
  const o = await sold(s, { shops: [sh] });
  await pay(s, o.sub);
  const kept = (await db.marketSellerReserve.findUniqueOrThrow({ where: { subOrderId: o.sub } })).heldCents;
  assert.equal(kept, 404);
  const d = await dispute(o);
  await decide(o, d, "lose");
  assert.deepEqual([(await db.marketSellerReserve.findUniqueOrThrow({ where: { subOrderId: o.sub } })).consumedCents, (await reversals(o.sub)).map((r) => r.amountCents), await owed(o.sub)], [404, [5046 - 404], -954]);
  const [back] = await audits(d.id, "market.chargeback.recovered");
  assert.equal(back.metadata.reserveCents, 404);
  await agrees(o, d);
});

test("won: the hold goes, the money is back, and nothing is ever taken from the seller", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  // Somebody else's hold on the same order stays.
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: o.sub, reason: "MANUAL", note: "Something else", by: "system", now: new Date() }));
  await decide(o, d, "win");
  const c = await get(d.id);
  assert.deepEqual([c.lostAt, c.attention, c.reinstatedCents, await heldBy(o.sub), await heldBy(o.sub, "MANUAL")], [null, null, 6000, 0, 1]);
  assert.deepEqual([await owed(o.sub), s.made("createTransferReversal").length, await account(o.orderId, "DISPUTE_EXPENSE")], [0, 0, 1500]);
  assert.equal((await audits(d.id, "market.chargeback.won")).length, 1);
  await agrees(o, d);
});

test("fraud is ours to carry, and so is every dispute fee", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o, { reason: "fraudulent" });
  await decide(o, d, "lose");
  assert.deepEqual([await owed(o.sub), s.made("createTransferReversal").length, await account(o.orderId, "DISPUTE_EXPENSE")], [0, 0, 7500]);
  assert.equal((await get(d.id)).allocations[0].sellerShareCents, 0);
  await agrees(o, d);
  await policy({ "disputes.lossBearer": "seller_all" });
  const p = await sold(s);
  const e = await dispute(p, { reason: "fraudulent" });
  await decide(p, e, "lose");
  assert.equal(await owed(p.sub), -954);
});

test("a refund first, then a dispute for all of it: the seller never pays the same money twice", { skip }, async () => {
  const o = await sold(s);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  assert.equal((await giveBack(s, o, { lines: [{ lineId: line.id, cents: 2000 }] })).state, "done");
  const before = await owed(o.sub);
  const d = await dispute(o, { amountCents: 6000 });
  await decide(o, d, "lose");
  const [a] = (await get(d.id)).allocations;
  assert.deepEqual([a.amountCents, a.sellerShareCents, before - (await owed(o.sub)), await account(o.orderId, "DISPUTE_EXPENSE")], [6000, 4000, 4000, 1500 + 2000]);
  await agrees(o, d);
});

test("more than was paid, and then a second dispute on the same payment", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o, { amountCents: 6100 });
  await decide(o, d, "lose");
  assert.deepEqual([(await get(d.id)).allocations[0].sellerShareCents, await owed(o.sub)], [6000, -954]);
  const e = await dispute(o, { amountCents: 1000 });
  await decide(o, e, "lose");
  assert.deepEqual([(await get(e.id)).allocations[0].sellerShareCents, await owed(o.sub)], [0, -954]);
  for (const x of [d, e]) await agrees(o, x);
});

test("part of the payment, twice: each loss counts", { skip }, async () => {
  const o = await sold(s);
  for (const cents of [2500, 3500]) await decide(o, await dispute(o, { amountCents: cents }), "lose");
  assert.equal(await owed(o.sub), -954);
  await checkLedger(assert, o.orderId);
});

test("two sellers: nobody pays until an admin says who it's about, and no cent gets lost", { skip }, async () => {
  const o = await sold(s, { shops: [await shop(), await shop()] });
  for (const x of o.subs) await pay(s, x.id);
  const d = await dispute(o, { amountCents: 7001 });
  assert.equal((await get(d.id)).attention, "allocate");
  await decide(o, d, "lose");
  let c = await get(d.id);
  assert.deepEqual([c.attention, c.lostAt, s.made("createTransferReversal").length, await heldBy(o.subs[0].id), await heldBy(o.subs[1].id)], ["allocate", null, 0, 1, 1]);
  const [x, y] = o.subs.map((p) => p.id);
  const allocate = (amounts, as = by()) => quiet(() => acts.allocateChargeback({ id: d.id, amounts, by: as }, gw));
  await assert.rejects(allocate([{ subOrderId: x, amountCents: 7001 }]), code("bad_allocation"));
  await assert.rejects(allocate([{ subOrderId: x, amountCents: 7001 }, { subOrderId: y, amountCents: 1 }]), code("bad_allocation"));
  await assert.rejects(allocate([{ subOrderId: x, amountCents: 5000 }, { subOrderId: y, amountCents: 2001 }], { actor: { id: o.owner.id, email: o.owner.email }, ip: "1" }), code("own_dispute"));
  await allocate([{ subOrderId: x, amountCents: 5000 }, { subOrderId: y, amountCents: 2001 }]);
  c = await get(d.id);
  assert.ok(c.lostAt);
  assert.deepEqual([await owed(x), await owed(y), (await reversals(x)).map((r) => r.amountCents), (await reversals(y)).map((r) => r.amountCents)], [0, 0, [5000], [2001]]);
  assert.equal(c.allocations.reduce((n, a) => n + a.amountCents, 0), 7001);
  await assert.rejects(allocate([{ subOrderId: x, amountCents: 7001 }, { subOrderId: y, amountCents: 0 }]), code("already_booked"));
  assert.equal((await audits(d.id, "market.chargeback.allocated")).length, 1);
  await agrees(o, d);
});

test("a seller it isn't about gets their payout back right away, and stops seeing it", { skip }, async () => {
  const o = await sold(s, { shops: [await shop(), await shop()] });
  const d = await dispute(o, { amountCents: 6000 });
  const [x, y] = o.subs.map((p) => p.id);
  assert.ok(await views.loadSellerChargeback(d.id, { userId: o.sellers[1].owner.id }));
  await quiet(() => acts.allocateChargeback({ id: d.id, amounts: [{ subOrderId: x, amountCents: 6000 }, { subOrderId: y, amountCents: 0 }], by: by() }, gw));
  assert.deepEqual([await heldBy(x), await heldBy(y), (await get(d.id)).attention], [1, 0, null]);
  assert.equal(await views.loadSellerChargeback(d.id, { userId: o.sellers[1].owner.id }), null);
  assert.equal((await views.loadSellerChargebacks(o.sellers[1].seller.id, "all", 1)).chargebacks.length, 0);
  assert.equal((await views.loadSellerChargebacks(o.sellers[0].seller.id, "all", 1)).chargebacks.length, 1);
});

test("Stripe can't take it back: the seller owes it, and it comes out of the next payout", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw refusal("balance_insufficient"); };
  await decide(o, d, "lose");
  s.fault = null;
  assert.deepEqual([(await reversals(o.sub)).map((r) => r.status), await owed(o.sub), (await get(d.id)).recoveredAt !== null], [["FAILED"], -6000, true]);
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A seller owes us money", link: { contains: o.orderId } } }), 1);
  await agrees(o, d);
  const next = await sold(s, { shops: [o.sellers[0]], items: [[{ priceCents: 10_000 }, 1]] });
  const r = await pay(s, next.sub);
  assert.deepEqual([r.offsetCents, await owed(o.sub)], [6000, 0]);
});

test("a dropped connection while taking money back never takes it twice", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  let calls = 0;
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "after") { calls += 1; throw timeout(); } };
  await decide(o, d, "lose");
  assert.deepEqual([(await reversals(o.sub)).map((r) => r.status), (await get(d.id)).recoveredAt, calls], [["PENDING"], null, 1]);
  s.fault = null;
  await sync(d);
  assert.deepEqual([(await reversals(o.sub)).map((r) => [r.status, r.amountCents]), await owed(o.sub), s.made("createTransferReversal").length], [[["SENT", 5046]], -954, 1]);
  await agrees(o, d);
});

test("won after it was lost: the loss stays in the ledger and a second journal undoes it, commission included", { skip }, async () => {
  const promoCode = await affiliateCode(500, "0.05");
  const o = await sold(s, { promoCode });
  await pay(s, o.sub);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const d = await dispute(o);
  const cents = (await get(d.id)).amountCents;
  assert.equal(cents, 5500);
  const was = await account(o.orderId, "COMMISSION_PAYABLE");
  assert.equal(was, -250);
  await decide(o, d, "lose");
  assert.equal(await account(o.orderId, "COMMISSION_PAYABLE"), 0);
  assert.equal((await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: line.id } })).status, "REVERSED");
  const rows = () => db.marketLedgerEntry.findMany({ where: { journalId: "chargeback:" + d.id + ":lost" }, orderBy: { id: "asc" } });
  const loss = await rows();
  const taken = (await reversals(o.sub))[0].amountCents;
  await decide(o, d, "win");
  await sync(d);
  assert.deepEqual(await rows(), loss);
  const c = await get(d.id);
  assert.ok(c.lateWinAt);
  assert.equal(c.attention, null);
  // What we took back is owed to them again, so the next payout sends it.
  assert.equal(await owed(o.sub), taken);
  assert.deepEqual([await account(o.orderId, "COMMISSION_PAYABLE"), await account(o.orderId, "DISPUTE_EXPENSE")], [-250, 1500]);
  assert.equal((await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: line.id } })).status, "PENDING");
  assert.equal((await audits(d.id, "market.chargeback.late_win")).length, 1);
  assert.equal(await check.findOpenChargeback(db, o.orderId), null);
  await agrees(o, d);
});

test("a status we don't know: nothing moves, and somebody is told", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const real = s.gw.retrieveDispute;
  s.gw.retrieveDispute = async (id) => ({ ...(await real(id)), status: "constructor" });
  await tell(o, d.dp);
  const c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.attention, c.lostAt, await heldBy(o.sub), await owed(o.sub)], ["constructor", "unknown_status", null, 1, 5046]);
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A bank dispute needs you", link: { contains: d.id } } }), 1);
  await assert.rejects(giveBack(s, o, { expectedCents: 6000 }), code("chargeback_open"));
  s.gw.retrieveDispute = real;
  await tell(o, d.dp);
  assert.equal((await get(d.id)).attention, null);
});

test("while the bank only asks, all of it can be refunded and nothing less. A dispute stops every refund", { skip }, async () => {
  const o = await sold(s);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const d = await dispute(o, { inquiry: true });
  assert.deepEqual([(await get(d.id)).isInquiry, (await get(d.id)).withdrawnCents, await heldBy(o.sub)], [true, 0, 1]);
  await assert.rejects(giveBack(s, o, { lines: [{ lineId: line.id, cents: 2000 }] }), code("inquiry_open"));
  await assert.rejects(accept(d), code("inquiry"));
  await assert.rejects(giveBack(s, o, { lines: [{ lineId: line.id, cents: 5000 }], expectedCents: 5000 }), code("inquiry_open"), "shipping is still left");
  assert.equal(s.made("createRefund").length, 0);
  assert.equal((await giveBack(s, o)).state, "done");
  // The full refund is what ends the bank's question.
  await tell(o, d.dp, "charge.dispute.closed");
  assert.deepEqual([(await get(d.id)).stripeStatus, await heldBy(o.sub), (await get(d.id)).attention], ["warning_closed", 0, null]);

  const p = await sold(s);
  const e = await dispute(p, { inquiry: true });
  await decide(p, e, "escalate", "charge.dispute.funds_withdrawn");
  assert.deepEqual([(await get(e.id)).isInquiry, (await get(e.id)).withdrawnCents], [false, 6000]);
  await assert.rejects(giveBack(s, p, { expectedCents: 6000 }), code("chargeback_open"));
  await decide(p, e, "lose");
  await assert.rejects(giveBack(s, p, { expectedCents: 6000 }), code("chargeback_lost"));
  assert.equal(s.made("createRefund").length, 1);
});

test("an inquiry Stripe says can't be refunded any more counts as a real dispute", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o, { inquiry: true });
  await db.marketChargeback.update({ where: { id: d.id }, data: { refundable: false } });
  await assert.rejects(giveBack(s, o, { expectedCents: 6000 }), code("chargeback_open"));
});

test("many syncs at once book it once", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  await sim.decideSimulatedDispute(s.store, d.dp, "lose");
  await quiet(() => Promise.allSettled(Array.from({ length: 6 }, () => lib.syncChargeback(s.gw, d.dp))));
  await sync(d);
  assert.equal(await db.marketLedgerEntry.count({ where: { journalId: "chargeback:" + d.id + ":lost" } }), 2);
  assert.deepEqual([(await audits(d.id, "market.chargeback.lost")).length, (await audits(d.id, "market.chargeback.recovered")).length, (await reversals(o.sub)).length, await owed(o.sub)], [1, 1, 1, -954]);
  const taken = (await s.gw.listTransferReversals({ transferId: (await transfers(o.sub))[0].stripeTransferId, limit: 100 })).data;
  assert.deepEqual(taken.map((r) => r.amountCents), [5046]);
  await agrees(o, d);
});

test("an old answer from Stripe that arrives late doesn't undo a newer one", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const real = s.gw.retrieveDispute;
  let slow = true;
  const late = { ...s.gw, retrieveDispute: async (id) => {
    const old = await real(id);
    // While this answer is on its way, the bank decides and another run saves that.
    if (slow) { slow = false; await sim.decideSimulatedDispute(s.store, d.dp, "lose"); await quiet(() => lib.syncChargeback(s.gw, d.dp)); }
    return old;
  } };
  await quiet(() => lib.syncChargeback(late, d.dp));
  const c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.closedAt !== null, await heldBy(o.sub), await owed(o.sub)], ["lost", true, 0, -954]);
  assert.equal(await db.notification.count({ where: { userId: o.owner.id, title: "A payment is disputed", link: { contains: d.id } } }), 1);
});

test("a second press while the first is still at Stripe is turned away, and one that died can be taken up later", { skip }, async () => {
  for (const [name, press] of [["submitDisputeEvidence", (d, now) => submit(d, 1, { now })], ["closeDispute", (d, now) => accept(d, { now })]]) {
    const o = await sold(s);
    const d = await dispute(o);
    await save(d, { uncategorized_text: "It arrived" });
    const real = s.gw[name];
    let asked = 0, open_, there;
    const gate = new Promise((r) => (open_ = r)), arrived = new Promise((r) => (there = r));
    s.gw[name] = async (i) => { asked += 1; there(); await gate; return real(i); };
    const first = press(d);
    await arrived;
    await assert.rejects(press(d), code("already_running"), name);
    open_();
    await first;
    assert.equal(asked, 1, name);
    // This one never got as far as Stripe.
    const p = await sold(s);
    const e = await dispute(p);
    await save(e, { uncategorized_text: "It arrived" });
    s.gw[name] = async () => { throw timeout(); };
    await assert.rejects(press(e), code("answer_unclear"));
    s.gw[name] = real;
    await assert.rejects(press(e), code("already_running"));
    await press(e, new Date(Date.now() + 121_000));
    assert.ok(["under_review", "lost"].includes((await get(e.id)).stripeStatus));
  }
});

test("evidence: a draft goes to Stripe as a draft, and only submitting sends it. Once", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const sent = [];
  for (const name of ["saveDisputeEvidence", "submitDisputeEvidence", "closeDispute"]) { const real = s.gw[name]; s.gw[name] = async (i) => { sent.push([name, i]); return real(i); }; }
  await assert.rejects(submit(d, 0), code("evidence_empty"));
  assert.deepEqual(await save(d, { uncategorized_text: SECRET, shipping_address: "12 Hidden Lane" }), { version: 1, atStripe: true });
  assert.equal((await s.gw.retrieveDispute(d.dp)).submissionCount, 0);
  assert.equal((await get(d.id)).evidenceSubmittedAt, null);
  await assert.rejects(save(d, { uncategorized_text: "An older page" }, 0), code("evidence_changed"));
  await assert.rejects(save(d, { uncategorized_text: "x".repeat(150_000), customer_name: "y" }, 1), code("evidence_too_long"));
  await assert.rejects(submit(d, 0), code("evidence_changed"));
  await assert.rejects(submit(d, 1, { expectedCents: 5999 }), code("amount_changed"));
  const two = await Promise.allSettled([submit(d, 1), submit(d, 1)]);
  assert.equal(two.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual(sent.map(([name]) => name), ["saveDisputeEvidence", "submitDisputeEvidence"]);
  assert.equal(new Set(sent.map(([, i]) => i.idempotencyKey)).size, 2);
  const c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.submittedBy, (await s.gw.retrieveDispute(d.dp)).submissionCount], ["under_review", superAdmin.id, 1]);
  await assert.rejects(submit(d, 1), code("already_submitted"));
  await assert.rejects(accept(d), code("already_submitted"));
  await assert.rejects(save(d, { uncategorized_text: "Too late" }, 1), code("already_submitted"));
  const trail = await audits(d.id);
  assert.deepEqual(["evidence_saved", "submitted", "accepted"].map((a) => trail.filter((t) => t.action === "market.chargeback." + a).length), [1, 1, 0]);
  assert.equal(trail.find((t) => t.action === "market.chargeback.submitted").actorId, superAdmin.id);
  const notes = await db.notification.findMany({ where: { link: { contains: d.id } } });
  assert.ok(!/Hidden/.test(bodies([trail, mails, notes])), "evidence stays out of audits, emails and notices");
});

test("accept: once, with the right amount, and the loss is booked the same way", { skip }, async () => {
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  await assert.rejects(accept(d, { expectedCents: 1 }), code("amount_changed"));
  const two = await Promise.allSettled([accept(d), accept(d)]);
  assert.equal(two.filter((r) => r.status === "fulfilled").length, 1);
  const c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.decision, c.decidedBy, await owed(o.sub), (await reversals(o.sub)).length], ["lost", "ACCEPT", superAdmin.id, -954, 1]);
  assert.equal((await audits(d.id, "market.chargeback.accepted")).length, 1);
  await assert.rejects(accept(d), code("wrong_status"));
  await agrees(o, d);
});

test("nothing is sent once the deadline passed, by our clock and not just Stripe's", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  await save(d, { uncategorized_text: "It arrived" });
  const at = (await get(d.id)).evidenceDueAt;
  const never = async () => assert.fail("Stripe must not be asked");
  s.gw.submitDisputeEvidence = never;
  s.gw.closeDispute = never;
  await assert.rejects(submit(d, 1, { now: at }), code("overdue"));
  await assert.rejects(accept(d, { now: at }), code("overdue"));
  await assert.rejects(quiet(() => acts.saveEvidence({ id: d.id, fields: { uncategorized_text: "More" }, version: 1, by: by(), now: at }, gw)), code("overdue"));
});

test("Stripe says no, or says nothing: a refusal can be tried again, an unclear answer waits", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  await save(d, { uncategorized_text: "It arrived" });
  const real = s.gw.submitDisputeEvidence;
  s.gw.submitDisputeEvidence = async () => { throw refusal("invalid"); };
  await assert.rejects(submit(d, 1), code("stripe_refused"));
  assert.equal((await get(d.id)).decision, null);
  // Stripe did it, but the answer got lost.
  s.gw.submitDisputeEvidence = async (i) => { await real(i); throw timeout(); };
  await assert.rejects(submit(d, 2), code("answer_unclear"));
  s.gw.submitDisputeEvidence = async () => assert.fail("it must not be sent again");
  await assert.rejects(submit(d, 2), (e) => ["already_submitted", "already_running"].includes(e.code));
  await sync(d);
  assert.ok((await get(d.id)).evidenceSubmittedAt);
  assert.equal((await audits(d.id, "market.chargeback.submitted")).length, 1);
});

test("no policy, no guess: a loss waits until the owner has said who pays", { skip }, async () => {
  for (const missing of ["disputes.lossBearer", "disputes.reversalTiming"]) {
    await policy({ [missing]: null });
    const o = await sold(s);
    await pay(s, o.sub);
    const d = await dispute(o);
    await assert.rejects(accept(d), code("policy_not_configured"));
    await decide(o, d, "lose");
    const c = await get(d.id);
    assert.deepEqual([c.lostAt, c.attention, await owed(o.sub), await heldBy(o.sub), s.made("createTransferReversal").length], [null, "policy", 0, 1, 0]);
    await policy();
    await sync(d);
    assert.deepEqual([(await get(d.id)).attention, await owed(o.sub), await heldBy(o.sub)], [null, -954, 0]);
    await agrees(o, d);
    s = stripe();
  }
  await policy({ "disputes.submitBufferHours": null });
  const o = await sold(s);
  const d = await dispute(o);
  assert.equal((await get(d.id)).sellerDueAt, null);
  await assert.rejects(save(d, { uncategorized_text: "x" }));
  await assert.rejects(quiet(() => acts.saveSellerEvidence({ id: d.id, sellerId: o.seller.id, text: "I shipped it on Monday", by: by() })), code("policy_not_configured"));
});

test("the policy is copied when it opens, so a later change doesn't reach it", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  await policy({ "disputes.lossBearer": "platform_all" });
  await decide(o, d, "lose");
  assert.equal(await owed(o.sub), -954);
});

test("at_open takes back early what isn't with us, and a win sends it out again", { skip }, async () => {
  await policy({ "disputes.reversalTiming": "at_open" });
  const o = await sold(s);
  await pay(s, o.sub);
  const d = await dispute(o);
  assert.deepEqual([(await reversals(o.sub)).map((r) => [r.amountCents, r.status]), await owed(o.sub), (await get(d.id)).lostAt], [[[5046, "SENT"]], 5046, null]);
  await decide(o, d, "win");
  assert.deepEqual([await owed(o.sub), await heldBy(o.sub)], [5046, 0]);
  const p = await sold(s);
  await pay(s, p.sub);
  const e = await dispute(p);
  await decide(p, e, "lose");
  assert.deepEqual([(await reversals(p.sub)).length, await owed(p.sub)], [1, -954]);
  await agrees(p, e);
});

test("won while Stripe never answered about taking it back early: it isn't taken any more", { skip }, async () => {
  await policy({ "disputes.reversalTiming": "at_open" });
  const o = await sold(s);
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  const d = await dispute(o);
  s.fault = null;
  await decide(o, d, "win");
  assert.deepEqual((await reversals(o.sub)).map((r) => r.status), ["PENDING"], "another run may still be asking");
  await db.marketTransferReversal.updateMany({ where: { chargebackId: d.id }, data: { createdAt: new Date(Date.now() - HOUR) } });
  await sync(d);
  assert.deepEqual([(await reversals(o.sub)).map((r) => r.status), s.made("createTransferReversal").length, await owed(o.sub), (await transfers(o.sub))[0].reversedCents], [["FAILED"], 1, 0, 0], "no second try");
  await agrees(o, d);
});

test("lost while a payout's end isn't known yet: the loss waits for it, then takes the payout back", { skip }, async () => {
  const o = await sold(s);
  const { listTransfers } = s.gw;
  s.gw.listTransfers = async () => { throw timeout(); };
  s.fault = ({ name, when }) => { if (name === "createTransfer" && when === "after") throw timeout(); };
  await pay(s, o.sub);
  assert.deepEqual((await transfers(o.sub)).map((t) => t.status), ["PENDING"]);
  const d = await dispute(o);
  await decide(o, d, "lose");
  assert.deepEqual([(await get(d.id)).lostAt, (await reversals(o.sub)).length], [null, 0]);
  s.fault = null;
  s.gw.listTransfers = listTransfers;
  await sync(d);
  assert.ok((await get(d.id)).lostAt);
  assert.deepEqual([(await transfers(o.sub)).map((t) => [t.status, t.reversedCents]), await owed(o.sub), s.made("createTransfer").length], [[["SENT", 5046]], -954, 1]);
  await agrees(o, d);
});

test("the deadline alerts: at our margin and a day before, each once, and not after an answer", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o, { dueInHours: 100 });
  const due = (await get(d.id)).evidenceDueAt.getTime();
  const alerts = () => db.notification.count({ where: { userId: superAdmin.id, link: { contains: d.id }, title: { in: ["A dispute needs its answer now", "Less than a day left to answer a dispute"] } } });
  const run = (hoursLeft) => lib.alertChargebackDeadlines(new Date(due - hoursLeft * HOUR));
  await run(49);
  assert.equal(await alerts(), 0);
  await run(48); await run(47);
  assert.equal(await alerts(), 1);
  await run(24); await run(3);
  assert.equal(await alerts(), 2);
  const e = await dispute(await sold(s), { dueInHours: 100 });
  await save(e, { uncategorized_text: "It arrived" });
  await submit(e, 1);
  await run(1);
  assert.equal(await db.notification.count({ where: { link: { contains: e.id }, title: { contains: "answer" }, type: "MARKET_CHARGEBACK" } }), 0);
});

test("the daily run finds a dispute no event told us about", { skip }, async () => {
  const o = await sold(s);
  const dp = (await sim.openSimulatedDispute(s.store, { chargeId: o.payment.stripeChargeId, seed: rnd() })).id;
  const report = await quiet(() => lib.syncAllChargebacks(gw, {}));
  assert.deepEqual([report.more, (await db.marketChargeback.findUniqueOrThrow({ where: { stripeDisputeId: dp } })).orderId], [false, o.orderId]);
  assert.equal(await heldBy(o.sub), 1);
});

test("reading the disputes by hand leaves out one's own orders, and the daily run reads them", { skip }, async () => {
  const o = await sold(s), theirs = await sold(s);
  const open = async (x) => (await sim.openSimulatedDispute(s.store, { chargeId: x.payment.stripeChargeId, seed: rnd() })).id;
  const [mine, other] = [await open(o), await open(theirs)];
  const me = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "SUPER_ADMIN" } });
  await db.sellerMember.create({ data: { sellerId: o.seller.id, userId: me.id, role: "STAFF" } });
  const known = (dp) => db.marketChargeback.count({ where: { stripeDisputeId: dp } });
  const r = await api("admin/market/chargebacks/sync", { as: me });
  assert.deepEqual([r.code, r.body.own, await known(mine), await known(other)], [200, 1, 0, 1]);
  assert.equal((await quiet(() => lib.syncAllChargebacks(gw, {}))).own, 0);
  assert.equal(await known(mine), 1);
});

test("our mark on a charge with no order: admins hear about it once. A book's dispute is nobody's business here", { skip }, async () => {
  await sold(s);
  const dp = "dp_" + rnd();
  const other = { ...s.gw, retrieveDispute: async () => ({ id: dp, chargeId: "ch_x" + dp, paymentIntentId: "pi_x" + dp, amountCents: 100, reason: "general", status: "needs_response", isChargeRefundable: true, evidenceDueAt: null, submissionCount: 0 }) };
  const group = (transferGroup) => ({ ...other, retrieveCharge: async (id) => ({ id, paymentIntentId: "pi_x" + dp, transferGroup }) });
  assert.deepEqual(await quiet(() => lib.syncChargeback(group(null), dp)), { state: "not_ours" });
  const alerts = () => db.notification.count({ where: { userId: superAdmin.id, link: { contains: dp } } });
  assert.equal(await alerts(), 0);
  for (let i = 0; i < 2; i++) assert.deepEqual(await quiet(() => lib.syncChargeback(group("mkt_gone" + dp), dp)), { state: "no_order" });
  assert.equal(await alerts(), 1);
  assert.equal(await db.marketChargeback.count({ where: { stripeDisputeId: dp } }), 0);
});

test("a fraud warning holds the payout and waits for a person. Nothing is refunded", { skip }, async () => {
  const o = await sold(s);
  const id = "issfr_" + rnd();
  const w = { id, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, fraud_type: "made_with_stolen_card", actionable: true };
  for (let i = 0; i < 2; i++) assert.equal((await event(s, "radar.early_fraud_warning.created", w)).status, 200);
  assert.deepEqual([await heldBy(o.sub, "FRAUD_WARNING"), s.made("createRefund").length, (await refunds(o.orderId)).length], [1, 0, 0]);
  assert.ok((await views.loadAdminChargebacks({ view: "waiting", page: 1, viewerId: superAdmin.id })).warnings.some((x) => x.id === id));
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A payment may be fraud" } }), 1);
  const route = (as, note = "Spoke to the buyer at 12 Hidden Lane, it's fine") => api("admin/market/fraud-warnings/[id]", { as, id, body: { note } });
  assert.deepEqual([(await route(null)).code, (await route({ ...plainAdmin })).code, (await route(superAdmin, "ok")).code], [403, 403, 400]);
  assert.equal(await heldBy(o.sub, "FRAUD_WARNING"), 1);
  assert.deepEqual([(await route(superAdmin)).code, (await route(superAdmin)).code, await heldBy(o.sub, "FRAUD_WARNING")], [200, 409, 0]);
  const [log] = await db.auditLog.findMany({ where: { action: "market.fraud_warning.handled", resourceId: id } });
  assert.equal(log.metadata.note, "Spoke to the buyer at [redacted], it's fine");
});

test("the routes: who may do what", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const call = (name, as, body = {}, method = "POST") => api("admin/market/chargebacks/[id]" + name, { as, id: d.id, body, method });
  const seller = { id: o.owner.id, email: o.owner.email, adminRole: "NONE" };
  const amounts = [{ subOrderId: o.sub, amountCents: 6000 }];
  const bodies_ = { "/submit": { expectedCents: 6000, version: 1 }, "/accept": { expectedCents: 6000 }, "/allocate": { amounts } };
  for (const [name, body] of Object.entries(bodies_)) {
    assert.deepEqual([(await call(name, null, body)).code, (await call(name, seller, body)).code, (await call(name, plainAdmin, body)).code], [403, 403, 403], name);
    assert.deepEqual([(await call(name, superAdmin, { ...body, extra: 1 })).code, (await call(name, superAdmin, body, "GET")).code], [400, 405], name);
  }
  assert.equal((await api("admin/market/chargebacks/sync", { as: plainAdmin })).code, 403);
  assert.equal((await get(d.id)).stripeStatus, "needs_response");
  const filled = await call("/evidence", plainAdmin, { action: "prefill" });
  assert.equal(filled.code, 200);
  assert.equal(filled.body.fields.customer_email_address, buyer.email);
  assert.equal((await call("/evidence", plainAdmin, { action: "save", version: 0, fields: { ...filled.body.fields, submit: "true" } })).code, 400);
  assert.deepEqual((await call("/evidence", plainAdmin, { action: "save", version: 0, fields: filled.body.fields })).body, { version: 1, atStripe: true });
  assert.equal((await call("/index", null, {}, "GET")).code, 403);
  const seen = await call("/index", plainAdmin, {}, "GET");
  assert.equal(seen.body.chargeback.evidence.version, 1);
  assert.equal((await call("/submit", superAdmin, bodies_["/submit"])).code, 200);
  assert.equal((await get(d.id)).stripeStatus, "under_review");
});

test("the seller's side: their own part only, nothing about the buyer, and what they write reaches our team", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const post = (as, body = { text: SECRET }) => api("market/seller/chargebacks/[id]/evidence", { as, id: d.id, body });
  const stranger = await shop();
  const asUser = (u) => ({ id: u.id, email: u.email, adminRole: "NONE" });
  const staff = await user();
  await db.sellerMember.create({ data: { sellerId: o.seller.id, userId: staff.id, role: "STAFF" } });
  assert.deepEqual([(await post(null)).code, (await post(asUser(stranger.owner))).code, (await post(asUser(staff))).code, (await post(asUser(buyer))).code], [401, 404, 403, 404]);
  assert.equal((await post(asUser(o.owner), { text: "short" })).code, 400);
  assert.equal((await post(asUser(o.owner))).code, 200);
  const v = await views.loadSellerChargeback(d.id, { userId: o.owner.id });
  assert.deepEqual([v.amountCents, v.paysCents, v.canAnswer, v.text], [6000, null, true, SECRET]);
  assert.equal((await views.loadSellerChargeback(d.id, { userId: staff.id })).canAnswer, false);
  assert.equal(await views.loadSellerChargeback(d.id, { userId: stranger.owner.id }), null);
  for (const x of [v, await views.loadSellerChargebacks(o.seller.id, "open", 1)]) assert.ok(!JSON.stringify(x).includes(buyer.email) && !/1\.2\.3\.4|stripeDispute|dp_sim/.test(JSON.stringify(x)));
  const admin = await views.loadAdminChargeback(d.id, plainAdmin, { canSimulate: true });
  assert.equal(admin.parts[0].answer.text, SECRET);
  assert.ok((await acts.prefillEvidence({ id: d.id, by: by() })).uncategorized_text.includes(SECRET));
  assert.ok(!bodies(await audits(d.id)).includes("Hidden"));
  const due = (await get(d.id)).sellerDueAt;
  await assert.rejects(acts.saveSellerEvidence({ id: d.id, sellerId: o.seller.id, text: "One more thing I know", by: by(), now: due }), code("overdue"));
  // The page a seller gets has the reason, the amount and the deadline, and none of our words about the bank.
  const Page = loadServer("src/pages/account/seller/chargebacks/[id].tsx", { ...base, "next/router": { useRouter: () => ({ asPath: "/", replace: async () => {}, query: {}, pathname: "/" }) }, "@/components/account/AccountNav": { AccountNav: () => null } }).default;
  const html = renderToStaticMarkup(React.createElement(Page, { c: v }));
  assert.match(html, /The buyer says it never arrived/);
  assert.match(html, /\$60\.00/);
  assert.match(html, /seller-due/);
});

test("the admin pages show what's going on in every state", { skip }, async () => {
  const router = { useRouter: () => ({ isReady: true, asPath: "/", pathname: "/", query: { id: "x" }, replace: async () => {}, push: async () => {} }) };
  let data = null;
  const ui = loadServer("src/components/admin/market/ui.tsx", { ...base, "next/router": router });
  const stubs_ = { ...base, "next/router": router, "@/components/layout/AdminLayout": { AdminLayout: () => null }, "@/components/admin/market/ui": { ...ui, useApi: () => ({ state: { status: "ready", data }, reload() {} }) } };
  const Detail = loadServer("src/pages/admin/market/chargebacks/[id].tsx", stubs_).default;
  const List = loadServer("src/pages/admin/market/chargebacks/index.tsx", stubs_).default;
  const market = { on: false, locked: false, environment: "preview" };
  const page = async (d, isSuper = true, viewer = superAdmin) => {
    data = JSON.parse(JSON.stringify({ chargeback: await views.loadAdminChargeback(d.id, viewer, { canSimulate: true }) }));
    return renderToStaticMarkup(React.createElement(Detail, { market, isSuper }));
  };
  const has = (html, ids) => Object.fromEntries(["allocation", "evidence", "accept-loss", "sent-evidence", "simulate-bank", "attention", "cannot-answer", "own-dispute"].map((t) => [t, html.includes('data-testid="' + t + '"')]).filter(([t, on]) => on || ids.includes(t)));
  const o = await sold(s);
  const d = await dispute(o);
  let html = await page(d);
  assert.deepEqual(has(html, []), { evidence: true, "accept-loss": true, "simulate-bank": true });
  assert.match(html, /\$60\.00/);
  html = await page(d, false, plainAdmin);
  assert.ok(!/>Send to the bank<|>Accept the loss</.test(html.split("<dialog")[0]), "a plain admin has no buttons for it");
  html = await page(d, true, o.owner);
  assert.deepEqual(has(html, []), { "simulate-bank": true, "own-dispute": true });
  await decide(o, d, "lose");
  html = await page(d);
  assert.deepEqual(has(html, []), { "simulate-bank": true });
  assert.match(html, /Lost bank dispute/);
  const two = await sold(s, { shops: [await shop(), await shop()] });
  assert.deepEqual(has(await page(await dispute(two)), []), { allocation: true, evidence: true, "simulate-bank": true, attention: true, "accept-loss": true });
  const three = await sold(s);
  assert.deepEqual(has(await page(await dispute(three, { inquiry: true })), []), { evidence: true, "simulate-bank": true });
  await event(s, "radar.early_fraud_warning.created", { id: "issfr_" + rnd(), charge: three.payment.stripeChargeId, payment_intent: three.payment.stripePaymentIntentId, fraud_type: "misc", actionable: true });
  data = await views.loadAdminChargebacks({ view: "waiting", page: 1, viewerId: superAdmin.id });
  html = renderToStaticMarkup(React.createElement(List, { market, isSuper: true }));
  for (const x of [/data-testid="fraud-warnings"/, /Sync from Stripe/, /The buyer says it never arrived/]) assert.match(html, x);
  assert.equal(await views.countChargebackWork(), data.waitingCount + data.warnings.length);
});

test("the buyer only reads that their bank is reviewing the payment, and only while it is", { skip }, async () => {
  const orders = loadServer("src/lib/market/order-views.ts", base);
  const o = await sold(s);
  assert.equal((await orders.loadBuyerOrder(o.orderId, buyer.id)).withBank, false);
  const d = await dispute(o);
  const seen = await orders.loadBuyerOrder(o.orderId, buyer.id);
  assert.equal(seen.withBank, true);
  assert.ok(!/chargeback|dispute|dp_/i.test(JSON.stringify(seen)));
  await decide(o, d, "lose");
  assert.equal((await orders.loadBuyerOrder(o.orderId, buyer.id)).withBank, false);
});

test("an admin who bought or sold it leaves it to somebody else", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  const own = { by: { actor: { id: o.owner.id, email: o.owner.email }, ip: "1" } };
  await save(d, { uncategorized_text: "It arrived" });
  await assert.rejects(submit(d, 1, own), code("own_dispute"));
  await assert.rejects(accept(d, own), code("own_dispute"));
  assert.equal((await views.loadAdminChargeback(d.id, o.owner, { canSimulate: false })).can.own, true);
});

test("a payout after a lost dispute doesn't lean on a charge that has no money left", { skip }, async () => {
  const o = await sold(s, { shops: [await shop(), await shop()] });
  const [x, y] = o.subs.map((p) => p.id);
  const d = await dispute(o, { amountCents: 6000 });
  await quiet(() => acts.allocateChargeback({ id: d.id, amounts: [{ subOrderId: x, amountCents: 6000 }, { subOrderId: y, amountCents: 0 }], by: by() }, gw));
  await decide(o, d, "lose");
  await pay(s, y);
  const [t] = await transfers(y);
  assert.deepEqual([t.status, t.usesSourceCharge], ["SENT", true]);
  const p = await sold(s, { shops: [await shop(), await shop()] });
  const e = await dispute(p, { amountCents: 12_000 });
  await quiet(() => acts.allocateChargeback({ id: e.id, amounts: [{ subOrderId: p.subs[0].id, amountCents: 12_000 }, { subOrderId: p.subs[1].id, amountCents: 0 }], by: by() }, gw));
  await decide(p, e, "lose");
  await pay(s, p.subs[1].id);
  assert.deepEqual((await transfers(p.subs[1].id)).map((t2) => [t2.status, t2.usesSourceCharge]), [["SENT", false]]);
});

test("a refund that settled a case and then bounced opens the case again, with its hold and a link for admins", { skip }, async () => {
  await policy({ "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "line_amount_paid", "protection.shortfallPayer": "seller_then_platform" });
  const cases = loadServer("src/lib/market/cases.ts", { ...base, "@/lib/market/flags": { isMarketEnabled: async () => true, getMarketFlags: async () => ({ enabled: true, stripeMode: "simulated" }), marketEnv: () => ({}) } });
  const decisions = loadServer("src/lib/market/case-decisions.ts", base);
  const o = await sold(s);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const as = (u) => ({ actor: { id: u.id, email: u.email }, ip: "1.2.3.4" });
  const { id } = await quiet(() => cases.openCase({ buyerId: buyer.id, by: as(buyer), input: { lineId: line.id, kind: "NOT_AS_DESCRIBED", quantity: 1, statement: "The lid was cracked right across" } }));
  await quiet(() => cases.sellerRespond({ caseId: id, sellerId: o.seller.id, userId: o.owner.id, action: "DECLINE", note: "We don't think so", by: as(o.owner) }));
  const d = await decisions.recommend({ caseId: id, by: as(plainAdmin), input: { outcome: "REFUND_FULL", cents: null, reason: "The photos show it came broken", overrideReason: null } });
  const p = await decisions.previewApproval({ caseId: id, decisionId: d.id, waive: false, by: as(superAdmin) }, gw);
  assert.equal((await quiet(() => decisions.approve({ caseId: id, decisionId: d.id, waiverReason: null, expectedCents: p.refundCents, expectedPlatformCents: p.pays.platformCents, expectedCardFeeCents: p.refund.ourCardFeeCents, by: as(superAdmin) }, gw))).state, "done");
  const [r] = await refunds(o.orderId);
  assert.deepEqual([(await db.marketCase.findUniqueOrThrow({ where: { id } })).status, await heldBy(o.sub, "CASE")], ["RESOLVED", 0]);
  const bounce = () => event(s, "refund.failed", { id: r.stripeRefundId, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, amount: r.amountCents, metadata: { marketRefundId: r.id } });
  for (let i = 0; i < 2; i++) assert.equal((await bounce()).status, 200);
  const c = await db.marketCase.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([c.status, c.outcome, c.marketRefundId, await heldBy(o.sub, "CASE"), (await refunds(o.orderId))[0].status], ["ESCALATED", null, null, 1, "FAILED"]);
  assert.equal((await audits(id, "market.case.reopened")).length, 1);
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "A case refund didn't arrive", link: "/admin/market/cases/" + id } }), 1);
  // The same money is sent again under a new approval. It's counted once, and the seller isn't charged a second time.
  const key = "market.sim." + r.stripeRefundId;
  await s.store.set(key, JSON.stringify({ ...JSON.parse(await s.store.get(key)), status: "failed" }));
  const before = [await owed(o.sub), await account(o.orderId, "PROTECTION_EXPENSE")];
  const d2 = await decisions.recommend({ caseId: id, by: as(plainAdmin), input: { outcome: "REFUND_FULL", cents: null, reason: "Sending it once more", overrideReason: null } });
  const p2 = await decisions.previewApproval({ caseId: id, decisionId: d2.id, waive: false, by: as(superAdmin) }, gw);
  assert.equal((await quiet(() => decisions.approve({ caseId: id, decisionId: d2.id, waiverReason: null, expectedCents: p2.refundCents, expectedPlatformCents: p2.pays.platformCents, expectedCardFeeCents: 0, by: as(superAdmin) }, gw))).state, "done");
  assert.deepEqual([await owed(o.sub), await account(o.orderId, "PROTECTION_EXPENSE")], before);
  assert.deepEqual([(await db.marketCase.findUniqueOrThrow({ where: { id } })).status, await heldBy(o.sub, "CASE"), (await refunds(o.orderId)).map((x) => x.status)], ["RESOLVED", 0, ["FAILED", "SUCCEEDED"]]);
  await checkLedger(assert, o.orderId);
});

// ---- Findings from the review of SP-M5d ----

const twoShops = async () => sold(s, { shops: [await shop(), await shop()] });
const divide = (d, amounts) => quiet(() => acts.allocateChargeback({ id: d.id, amounts: amounts.map(([subOrderId, amountCents]) => ({ subOrderId, amountCents })), by: by() }, gw));
/** What Stripe says about disputes from now on, on top of what the simulator knows. */
const stripeSays = (over) => { const real = s.gw.retrieveDispute; s.gw.retrieveDispute = async (id) => { const d = await real(id); return { ...d, ...(typeof over === "function" ? over(d) : over) }; }; return () => { s.gw.retrieveDispute = real; }; };
const isHeld = async (sub) => { const before = s.made("createTransfer").length; await pay(s, sub); return s.made("createTransfer").length === before; };
const ownerAs = (o) => ({ id: o.owner.id, email: o.owner.email, adminRole: "SUPER_ADMIN" });

test("won after a loss that was never booked: the holds go, it's logged and everybody hears", { skip }, async () => {
  for (const unset of [false, true]) {
    await policy(unset ? { "disputes.lossBearer": null } : {});
    const o = unset ? await sold(s) : await twoShops();
    const d = await dispute(o);
    await decide(o, d, "lose");
    assert.deepEqual([(await get(d.id)).lostAt, await heldBy(o.sub)], [null, 1]);
    // Somebody else's hold on the same order stays.
    await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: o.sub, reason: "MANUAL", note: "Something else", by: "system", now: new Date() }));
    await decide(o, d, "win");
    await sync(d);
    for (const x of o.subs) assert.equal(await heldBy(x.id), 0);
    assert.equal(await heldBy(o.sub, "MANUAL"), 1);
    assert.deepEqual([(await get(d.id)).attention, (await audits(d.id, "market.chargeback.won")).length], [null, 1]);
    assert.equal(await db.notification.count({ where: { userId: superAdmin.id, title: "We won a bank dispute", link: { contains: d.id } } }), 1);
    for (const x of o.sellers) assert.equal(await db.notification.count({ where: { userId: x.owner.id, title: "A bank dispute is over", link: { contains: d.id } } }), 1);
    if (!unset) assert.equal(await isHeld(o.subs[1].id), false);
    await agrees(o, d);
  }
});

test("the disputed amount changes after it was divided: every seller is on hold again until it's divided again", { skip }, async () => {
  const o = await twoShops();
  const [x, y] = o.subs.map((p) => p.id);
  const d = await dispute(o);
  await divide(d, [[x, (await get(d.id)).amountCents], [y, 0]]);
  assert.deepEqual([await heldBy(x), await heldBy(y)], [1, 0]);
  const undo = stripeSays({ amountCents: 11_000 });
  await tell(o, d.dp);
  assert.deepEqual([(await get(d.id)).attention, await heldBy(x), await heldBy(y), await isHeld(y)], ["allocate", 1, 1, true]);
  await divide(d, [[x, 11_000], [y, 0]]);
  assert.deepEqual([await heldBy(x), await heldBy(y)], [1, 0]);
  // Once it's won, a change of the amount holds nothing any more.
  undo();
  await decide(o, d, "win");
  assert.deepEqual([await heldBy(x), await heldBy(y)], [0, 0]);
});

test("the bank closes its question and then says it's lost: nobody is paid until it's divided", { skip }, async () => {
  const o = await twoShops();
  const d = await dispute(o, { inquiry: true });
  await decide(o, d, "close_inquiry");
  assert.equal(await heldBy(o.sub), 0);
  stripeSays({ status: "lost" });
  await tell(o, d.dp, "charge.dispute.closed");
  for (const x of o.subs) assert.deepEqual([await heldBy(x.id), await isHeld(x.id)], [1, true]);
  assert.equal((await get(d.id)).attention, "allocate");
});

test("a hold a Super Admin lifted by hand stays lifted while the loss waits", { skip }, async () => {
  const o = await twoShops();
  const d = await dispute(o);
  const h = await db.marketPayoutHold.findFirstOrThrow({ where: { subOrderId: o.sub, reason: "CHARGEBACK", releasedAt: null } });
  await holds.releaseHold({ holdId: h.id, note: "This part is fine, I checked", by: by() });
  await decide(o, d, "lose");
  await sync(d);
  assert.deepEqual([await heldBy(o.sub), await heldBy(o.subs[1].id)], [0, 1]);
});

test("a question that was answered becomes a dispute: the same draft can be sent again, and it really goes", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o, { inquiry: true });
  await save(d, { uncategorized_text: "It arrived" });
  await submit(d, 1);
  assert.equal((await get(d.id)).stripeStatus, "warning_under_review");
  await decide(o, d, "escalate", "charge.dispute.funds_withdrawn");
  let c = await get(d.id);
  // Stripe still counts the first answer. That isn't an answer to the dispute.
  assert.deepEqual([c.stripeStatus, c.evidenceSubmittedAt, c.decision, c.evidenceDraft.version, c.evidenceDraft.fields.uncategorized_text, (await s.gw.retrieveDispute(d.dp)).submissionCount], ["needs_response", null, null, 2, "It arrived", 1]);
  await submit(d, 2);
  c = await get(d.id);
  assert.deepEqual([c.stripeStatus, c.evidenceSubmittedAt !== null, (await s.gw.retrieveDispute(d.dp)).submissionCount], ["under_review", true, 2]);
  assert.equal((await audits(d.id, "market.chargeback.submitted")).length, 2);
});

test("a dispute that ends without our answer isn't logged as answered because the question was", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o, { inquiry: true });
  await save(d, { uncategorized_text: "It arrived" });
  await submit(d, 1);
  await decide(o, d, "escalate", "charge.dispute.funds_withdrawn");
  await sync(d);
  await decide(o, d, "lose");
  assert.deepEqual([(await audits(d.id, "market.chargeback.submitted")).length, (await get(d.id)).evidenceSubmittedAt], [1, null]);

  // When Stripe starts counting again after the change, an answer sent by hand there is still noticed.
  const p = await sold(s);
  const e = await dispute(p, { inquiry: true });
  await save(e, { uncategorized_text: "It arrived" });
  await submit(e, 1);
  await decide(p, e, "escalate", "charge.dispute.funds_withdrawn");
  let undo = stripeSays({ submissionCount: 0 });
  await sync(e);
  undo();
  undo = stripeSays({ submissionCount: 1, status: "under_review" });
  await sync(e);
  undo();
  const c = await get(e.id);
  assert.deepEqual([c.submittedBy, (await audits(e.id, "market.chargeback.submitted")).length], ["stripe", 2]);
});

test("Stripe repeats an old reply and the bank still waits: that counts as not sent, and the draft stays editable", { skip }, async () => {
  for (const [name, press] of [["submitDisputeEvidence", (d, v) => submit(d, v)], ["closeDispute", (d) => accept(d)]]) {
    const o = await sold(s);
    const d = await dispute(o);
    await save(d, { uncategorized_text: "It arrived" });
    const real = s.gw[name];
    s.gw[name] = async () => ({ ...(await s.gw.retrieveDispute(d.dp)), status: "under_review", submissionCount: 1 });
    await assert.rejects(press(d, 1), code("not_sent"), name);
    s.gw[name] = real;
    const c = await get(d.id);
    assert.deepEqual([c.decision, c.decidedAt, c.evidenceSubmittedAt, c.evidenceDraft.version], [null, null, null, 2], name);
    assert.deepEqual(await save(d, { uncategorized_text: "It arrived on Monday" }, 2), { version: 3, atStripe: true });
    await press(d, 3);
    assert.ok(["under_review", "lost"].includes((await get(d.id)).stripeStatus));
  }
});

test("no clear answer, and Stripe turns out not to have it: after two minutes the draft can be changed again", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  await save(d, { uncategorized_text: "It arrived" });
  const real = s.gw.submitDisputeEvidence;
  s.gw.submitDisputeEvidence = async () => { throw timeout(); };
  await assert.rejects(submit(d, 1), code("answer_unclear"));
  s.gw.submitDisputeEvidence = real;
  await sync(d);
  assert.equal((await get(d.id)).decision, "CHALLENGE", "it may still be on its way");
  await assert.rejects(save(d, { uncategorized_text: "Changed" }, 1), code("already_decided"));
  await db.marketChargeback.update({ where: { id: d.id }, data: { decidedAt: new Date(Date.now() - 121_000) } });
  await sync(d);
  const c = await get(d.id);
  assert.deepEqual([c.decision, c.decidedAt, c.evidenceDraft.version, (await audits(d.id, "market.chargeback.answer_not_sent")).length], [null, null, 2, 1]);
  await save(d, { uncategorized_text: "Changed" }, 2);
  await accept(d);
  assert.equal((await get(d.id)).stripeStatus, "lost");
});

test("the shop's own Super Admin can't touch its dispute or fraud warning, or read what's in the evidence", { skip }, async () => {
  const o = await sold(s);
  const w = "issfr_" + rnd();
  await event(s, "radar.early_fraud_warning.created", { id: w, charge: o.payment.stripeChargeId, payment_intent: o.payment.stripePaymentIntentId, fraud_type: "misc", actionable: true });
  const d = await dispute(o);
  await save(d, { uncategorized_text: SECRET, customer_email_address: buyer.email });
  await db.marketChargeback.update({ where: { id: d.id }, data: { evidenceDraft: { ...(await get(d.id)).evidenceDraft, seller: { [o.sub]: { text: SECRET, at: new Date().toISOString() } } } } });
  const as = ownerAs(o);
  const call = (name, body) => api("admin/market/chargebacks/[id]/" + name, { as, id: d.id, body });
  const replies = [
    await call("submit", { expectedCents: 6000, version: 1 }), await call("accept", { expectedCents: 6000 }), await call("evidence", { action: "save", version: 1, fields: { uncategorized_text: "x" } }),
    await call("evidence", { action: "prefill" }), await api("admin/market/fraud-warnings/[id]", { as, id: w, body: { note: "My own shop, all fine" } }),
  ];
  for (const [i, r] of replies.entries()) { assert.equal(r.code, 403, "request " + i); assert.ok(!JSON.stringify(r.body).includes(buyer.email)); }
  assert.deepEqual([await heldBy(o.sub, "FRAUD_WARNING"), (await get(d.id)).stripeStatus, (await get(d.id)).evidenceDraft.version], [1, "needs_response", 1]);
  const seen = JSON.stringify((await api("admin/market/chargebacks/[id]/index", { as, id: d.id, method: "GET" })).body);
  assert.ok(seen.includes(d.id) && !seen.includes(buyer.email) && !seen.includes("Hidden"));
  // The buyer is treated the same, and any other admin still reads it.
  await assert.rejects(acts.prefillEvidence({ id: d.id, by: { actor: { id: buyer.id, email: buyer.email }, ip: "1" } }), code("own_dispute"));
  const other = JSON.stringify((await api("admin/market/chargebacks/[id]/index", { as: plainAdmin, id: d.id, method: "GET" })).body);
  assert.ok(other.includes(buyer.email) && other.includes("Hidden"));

  const { FraudWarnings } = loadServer("src/components/admin/market/FraudWarnings.tsx", { ...base, "next/router": { useRouter: () => ({ asPath: "/", query: {}, pathname: "/" }) } });
  const form = async (viewer) => {
    const r = await api("admin/market/chargebacks/index", { as: viewer, method: "GET", query: { view: "waiting" } });
    const html = renderToStaticMarkup(React.createElement(FraudWarnings, { warnings: r.body.warnings.filter((x) => x.id === w), isSuper: true, reload() {} }));
    return [html.includes("<form"), html.includes("own-warning")];
  };
  assert.deepEqual([await form(as), await form(superAdmin)], [[false, true], [true, false]]);
  assert.equal((await api("admin/market/fraud-warnings/[id]", { as: superAdmin, id: w, body: { note: "Spoke to the buyer, it's fine" } })).code, 200);
});

test("lost while a refund's end isn't known yet: the loss waits for it", { skip }, async () => {
  const refund = loadServer("src/lib/market/refund.ts", base);
  const o = await sold(s);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw timeout(); };
  await giveBack(s, o, { lines: [{ lineId: line.id, cents: 2000 }] });
  s.fault = null;
  const d = await dispute(o);
  await decide(o, d, "lose");
  const [r0] = await refunds(o.orderId);
  assert.deepEqual([(await refunds(o.orderId)).map((r) => r.status), (await get(d.id)).lostAt, await heldBy(o.sub)], [["PENDING"], null, 1]);
  await quiet(() => refund.runRefund(s.gw, r0.id, { resumed: true, by: "system" }));
  await sync(d);
  const c = await get(d.id);
  assert.ok(c.lostAt);
  assert.deepEqual(c.allocations.map((a) => [a.amountCents, a.sellerShareCents]), [[6000, 4000]]);
  await agrees(o, d);
});

test("won after a loss, but the bank's money isn't back yet: the seller's share waits for it", { skip }, async () => {
  const o = await sold(s);
  const d = await dispute(o);
  await decide(o, d, "lose");
  const real = s.gw.retrieveBalanceTransactionsForDispute;
  s.gw.retrieveBalanceTransactionsForDispute = async (id) => (await real(id)).filter((t) => t.amountCents < 0);
  await decide(o, d, "win");
  assert.deepEqual([(await get(d.id)).lateWinAt, (await get(d.id)).attention, await owed(o.sub), (await check.findOpenChargeback(db, o.orderId))?.lost], [null, "money", -954, true]);
  s.gw.retrieveBalanceTransactionsForDispute = real;
  await sync(d);
  assert.deepEqual([(await get(d.id)).lateWinAt !== null, (await get(d.id)).attention, await owed(o.sub)], [true, null, 5046]);
  await agrees(o, d);
});

test("a seller with nothing in the dispute can't write evidence for it", { skip }, async () => {
  const o = await twoShops();
  const [x, y] = o.subs.map((p) => p.id);
  const d = await dispute(o);
  await divide(d, [[x, (await get(d.id)).amountCents], [y, 0]]);
  const write = (i) => quiet(() => acts.saveSellerEvidence({ id: d.id, sellerId: o.sellers[i].seller.id, text: "I shipped it on Monday", by: by() }));
  await assert.rejects(write(1), code("not_found"));
  await write(0);
  assert.deepEqual(Object.keys((await get(d.id)).evidenceDraft.seller), [x]);
});

test("the bank's test buttons: gone in production, there on Preview", { skip }, async () => {
  const { createDbSimulatedGateway, settingStore } = loadServer("src/lib/market/gateway/simulated.ts", base);
  const o = await sold(s);
  const d = await dispute(o);
  // The route changes the simulated Stripe in the database, so this one has to live there.
  const store = settingStore(db);
  for (const id of [d.dp, o.payment.stripeChargeId, o.payment.stripePaymentIntentId]) await store.set("market.sim." + id, await s.store.get("market.sim." + id));
  for (const t of await s.gw.retrieveBalanceTransactionsForDispute(d.dp)) await store.set("market.sim." + t.id, JSON.stringify(t));
  site.gw = createDbSimulatedGateway();
  const before = process.env.VERCEL_ENV;
  const press = async (env) => { process.env.VERCEL_ENV = env; return (await api("admin/market/chargebacks/[id]/simulate", { as: superAdmin, id: d.id, body: { what: "lose" } })).code; };
  try {
    assert.deepEqual([await press("production"), (await get(d.id)).stripeStatus], [404, "needs_response"]);
    assert.deepEqual([await press("preview"), (await get(d.id)).stripeStatus], [200, "lost"]);
  } finally {
    if (before === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = before;
    await db.setting.deleteMany({ where: { key: { startsWith: "market.sim." } } });
  }
});

test("a broken deadline check doesn't stop the cases, and the job still fails for it", { skip }, async () => {
  const ran = [];
  let broken = true;
  const handler = loadServer("src/pages/api/cron.ts", {
    ...base,
    "@/lib/market/chargebacks": { ...lib, alertChargebackDeadlines: async () => { if (broken) throw new Error("alerts broke"); return 2; } },
    "@/lib/market/case-decisions": { resumeDecisions: async () => { ran.push("decisions"); return { settled: 3, failed: 0 }; } },
    "@/lib/market/cases": { sweepCases: async () => { ran.push("cases"); return { off: false, escalated: 1, reminded: 0, failed: 0, more: false }; } },
  }).default;
  const secret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-only";
  const call = async () => {
    const res = { code: 200, setHeader() {}, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } };
    await quiet(() => handler({ method: "GET", query: { job: "market-cases" }, headers: { authorization: "Bearer test-only" } }, res));
    return res;
  };
  try {
    const r = await call();
    assert.deepEqual([r.code, ran], [500, ["decisions", "cases"]]);
    assert.match(r.body.error, /^Cases: 3 settled.*bookings:.*dispute deadlines not checked: alerts broke$/);
    assert.equal((await db.cronJob.findUniqueOrThrow({ where: { key: "market-cases" } })).status, "FAILED");
    broken = false;
    const ok = await call();
    assert.equal(ok.code, 200);
    assert.match(ok.body.message, /2 dispute deadlines close/);
  } finally {
    if (secret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = secret;
  }
});
