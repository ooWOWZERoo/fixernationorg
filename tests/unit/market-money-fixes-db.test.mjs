// The findings of the final money audit, against a real, throwaway Postgres and the simulated Stripe. See
// _market-db.mjs for how to run it: a card fee waived on a refund that's sent again, a canceled order whose dispute is
// lost, and a card fee whose event never came.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { account, audits, base, by, checkLedger, code as affiliateCode, db, event, giveBack, holds, owed, paid, pay, plainAdmin, prepare, quiet, refund, refunds, rnd, shop, sim, site, skip, sold, stripe, superAdmin, timeout, transfers, user } from "./_market-money.mjs";

const POLICY = {
  "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "order_amount_paid", "protection.shortfallPayer": "seller_then_platform",
  "disputes.lossBearer": "seller_goods_platform_fraud", "disputes.reversalTiming": "after_loss_or_accept", "disputes.sellerEvidenceHours": "72", "disputes.submitBufferHours": "48",
};
let cases, lib, disputes, feesLib, s;
const set = (k, value) => db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } });
const clean = () => db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } });
before(async () => {
  await prepare();
  if (skip) return;
  cases = loadServer("src/lib/market/cases.ts", base);
  lib = loadServer("src/lib/market/case-decisions.ts", base);
  disputes = loadServer("src/lib/market/chargebacks.ts", base);
  feesLib = loadServer("src/lib/market/processing-fee.ts", base);
});
beforeEach(async () => { if (skip) return; await clean(); for (const [k, v] of Object.entries(POLICY)) await set(k, v); s = stripe(); site.gw = s.gw; });
after(async () => { if (!skip) await clean(); await disconnect(); });

const byOf = (u) => ({ actor: { id: u.id, email: u.email }, ip: "1.2.3.4" });
const code = (want) => (err) => { assert.equal(err.code, want, String(err)); return true; };
const gw = async () => s.gw;
const sums = (orderId, ...names) => Promise.all(names.map((n) => account(orderId, n)));

// ---- M1: the card fee on a refund that's sent again ----

/** Paid out, then a case refunds it, and the bank sends the refund back. `between` happens before it bounces. */
async function bounced({ cents = null, between } = {}) {
  const sh = await shop();
  const o = await sold(s, { shops: [sh], who: await user() });
  await pay(s, o.sub);
  const { buyerId } = await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } });
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const { id: caseId } = await quiet(() => cases.openCase({ buyerId, by: byOf({ id: buyerId }), input: { lineId: line.id, kind: "NOT_AS_DESCRIBED", quantity: 1, statement: "The lid was cracked right across", requestedCents: 6000 } }));
  await quiet(() => cases.sellerRespond({ caseId, sellerId: o.seller.id, userId: o.owner.id, action: "DECLINE", note: "We don't think so", by: byOf(o.owner) }));
  const c = { ...o, caseId, input: { outcome: cents ? "REFUND_PARTIAL" : "REFUND_FULL", cents, reason: "The photos show it came broken", overrideReason: null } };
  assert.equal((await approve(c)).state, "done");
  await between?.(c, sh);
  await sendBack(c);
  return c;
}
async function sendBack(c) {
  const row = (await refunds(c.orderId)).findLast((r) => r.status !== "FAILED");
  const key = "market.sim." + row.stripeRefundId;
  await s.store.set(key, JSON.stringify({ ...JSON.parse(await s.store.get(key)), status: "failed" }));
  assert.equal((await event(s, "refund.failed", { id: row.stripeRefundId, charge: c.payment.stripeChargeId, payment_intent: c.payment.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: row.id } })).status, 200);
}
async function approve(c, waive = false) {
  const d = await lib.recommend({ caseId: c.caseId, by: byOf(plainAdmin), input: c.input });
  c.seen = await lib.previewApproval({ caseId: c.caseId, decisionId: d.id, waive, by: byOf(superAdmin) }, gw);
  return quiet(() => lib.approve({ caseId: c.caseId, decisionId: d.id, waiverReason: waive ? "Our mistake" : null, expectedCents: c.seen.refundCents, expectedPlatformCents: c.seen.pays?.platformCents ?? 0, expectedCardFeeCents: c.seen.refund.ourCardFeeCents ?? 0, by: byOf(superAdmin) }, gw));
}
const last = async (c) => (await refunds(c.orderId)).at(-1);

test("a waiver on a resent refund only gives the seller what buyer protection hadn't covered", { skip }, async () => {
  const c = await bounced({ cents: 5900 });
  assert.deepEqual([await owed(c.sub), await account(c.orderId, "PROTECTION_EXPENSE")], [0, 104]);
  assert.equal((await approve(c, true)).state, "done");
  assert.deepEqual([await owed(c.sub), ...(await sums(c.orderId, "PROTECTION_EXPENSE", "PROCESSING_EXPENSE"))], [97, 0, 201]);
  const row = await last(c);
  assert.deepEqual([row.waivedCents, c.seen.refund.ourCardFeeCents, c.seen.refund.parts[0].willOweCents, c.seen.pays.platformCents], [201, 201, 0, 0], "the preview showed the same figure");
  const [log] = await audits(row.id, "market.refund.processing_waived");
  assert.deepEqual([log.metadata.waivedCents, log.metadata.fromProtectionCents], [201, 104]);
  // Finished once more, and paid out once.
  await quiet(() => refund.runRefund(s.gw, row.id, { resumed: true, by: "system" }));
  for (const h of await db.marketPayoutHold.findMany({ where: { subOrderId: c.sub, releasedAt: null } })) await db.$transaction((tx) => holds.releasePayoutHold(tx, { holdId: h.id, note: "Looked at", by: "system", now: new Date() }));
  assert.equal((await pay(s, c.sub)).sentCents, 97);
  assert.deepEqual([await owed(c.sub), (await transfers(c.sub)).map((t) => t.amountCents)], [0, [5046, 97]]);
  await checkLedger(assert, c.orderId);
});

test("the preview takes off only what the seller gets from the waiver", { skip }, async () => {
  const c = await bounced({ cents: 5900 });
  // Something else the seller owes on this order. All that was sent for it has been taken back already.
  const part = { type: "ADJUSTMENT", orderId: c.orderId, subOrderId: c.sub, sellerId: c.seller.id };
  await loadServer("src/lib/market/ledger.ts", base).postJournal({ journalId: "test:" + rnd(), simulated: true, entries: [{ ...part, account: "SELLER_PAYABLE", amountCents: 300 }, { ...part, account: "PLATFORM_REVENUE", amountCents: -300 }] }, { actor: "system" });
  await approve(c, true);
  assert.equal(c.seen.refund.parts[0].willOweCents, 300 - 97);
});

test("a waiver on a fully refunded order adds nothing when protection had covered the fee, even when it bounces again", { skip }, async () => {
  const c = await bounced();
  assert.deepEqual([await owed(c.sub), await account(c.orderId, "PROTECTION_EXPENSE")], [0, 204]);
  for (let i = 0; i < 2; i++) {
    assert.equal((await approve(c, true)).state, "done");
    assert.deepEqual([await owed(c.sub), ...(await sums(c.orderId, "PROTECTION_EXPENSE", "PROCESSING_EXPENSE", "REFUND_CLEARING"))], [0, 0, 204, -6000]);
    if (i === 0) await sendBack(c);
  }
  await checkLedger(assert, c.orderId);
});

test("a waiver is refused, before anything is sent, when the seller already paid the fee out of another order", { skip }, async () => {
  await set("protection.shortfallPayer", "seller_only");
  const c = await bounced({ between: async (o, sh) => {
    assert.equal(await owed(o.sub), -204);
    const next = await sold(s, { shops: [sh] });
    assert.equal((await pay(s, next.sub)).offsetCents, 204);
  } });
  assert.equal(await owed(c.sub), 0);
  const made = s.made("createRefund").length;
  await assert.rejects(approve(c, true), code("fee_already_taken"));
  // The same under the lock, for whoever got past the preview.
  const first = (await refunds(c.orderId))[0];
  await assert.rejects(quiet(() => refund.startRefundAgain({ orderId: c.orderId, firstId: first.id, reason: "Send it again", waiverReason: "Our mistake", nonce: "again:" + first.id + ":" + rnd(), expectedCents: 6000, by: by() }, gw)), code("fee_already_taken"));
  assert.deepEqual([s.made("createRefund").length, (await refunds(c.orderId)).length, await owed(c.sub)], [made, 1, 0]);
  assert.equal((await approve(c)).state, "done", "without the waiver it can be sent");
  assert.deepEqual([await owed(c.sub), await account(c.orderId, "REFUND_CLEARING")], [0, -6000]);
  await checkLedger(assert, c.orderId);
});

test("a debt the seller still has on this order can be waived", { skip }, async () => {
  await set("protection.shortfallPayer", "seller_only");
  const c = await bounced();
  assert.equal(await owed(c.sub), -204);
  assert.equal((await approve(c, true)).state, "done");
  assert.deepEqual([await owed(c.sub), ...(await sums(c.orderId, "PROTECTION_EXPENSE", "PROCESSING_EXPENSE"))], [0, 0, 204]);
});

// ---- L1: a canceled order whose dispute is lost ----

/** The seller cancels, Stripe doesn't answer, and the buyer's bank opens a dispute before the refund is sent. */
async function canceledThenDisputed({ reason, amountCents, ...opts }) {
  const o = await paid(s, { who: await user(), ...opts });
  s.fault = ({ name }) => { if (name === "createRefund") throw timeout(); };
  await quiet(() => refund.cancelSubOrder({ subOrderId: o.sub, sellerId: o.seller.id, reason: "Out of stock now", by: by() }, gw));
  s.fault = null;
  const d = await openDispute(o, { reason, amountCents });
  const [r] = await refunds(o.orderId);
  await db.marketRefund.update({ where: { id: r.id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
  await quiet(() => refund.runRefund(s.gw, r.id, { resumed: true, by: "system" }));
  assert.deepEqual([(await last(o)).status, (await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } })).status], ["FAILED", "CANCELED"]);
  return { ...o, d, refundId: r.id };
}
async function openDispute(o, opts) {
  const { id } = await sim.openSimulatedDispute(s.store, { chargeId: o.payment.stripeChargeId, seed: rnd(), ...opts });
  await quiet(() => disputes.syncChargeback(s.gw, id));
  return id;
}
const decide = async (dp, what) => { await sim.decideSimulatedDispute(s.store, dp, what); for (let i = 0; i < 2; i++) await quiet(() => disputes.syncChargeback(s.gw, dp)); };
const closing = (orderId) => db.marketLedgerEntry.findMany({ where: { orderId, journalId: { contains: ":canceled-part:" } } });

for (const [reason, left, expense] of [["fraudulent", 0, 1500 + 204], ["product_not_received", -204, 1500]]) {
  test("a canceled order that's lost to a " + reason + " dispute keeps no earnings and no fee of ours", { skip }, async () => {
    const o = await canceledThenDisputed({ reason });
    assert.equal(await owed(o.sub), 5046);
    await decide(o.d, "lose");
    assert.deepEqual([await owed(o.sub), ...(await sums(o.orderId, "PLATFORM_REVENUE", "DISPUTE_EXPENSE", "DISPUTE_CLEARING"))], [left, 0, expense, 0]);
    const rows = await closing(o.orderId);
    assert.deepEqual([new Set(rows.map((r) => r.journalId)).size, rows.reduce((n, r) => n + r.amountCents, 0)], [1, 0]);
    await checkLedger(assert, o.orderId);
    await assert.rejects(giveBack(s, o), code("chargeback_lost"));
    // Won after all: it's a canceled order that waits for its refund again.
    await decide(o.d, "win");
    assert.deepEqual([await owed(o.sub), ...(await sums(o.orderId, "PLATFORM_REVENUE", "DISPUTE_EXPENSE"))], [5046, -750, 1500]);
    assert.equal((await giveBack(s, o)).state, "done");
    assert.deepEqual([await owed(o.sub), ...(await sums(o.orderId, "PLATFORM_REVENUE", "REFUND_CLEARING"))], [-204, 0, -6000]);
    await checkLedger(assert, o.orderId);
  });
}

test("our part of a discount and the affiliate's commission come back too", { skip }, async () => {
  const o = await canceledThenDisputed({ reason: "fraudulent", promoCode: await affiliateCode(500, "0.05") });
  const lost = o.payment.totalCents;
  assert.ok((await account(o.orderId, "DISCOUNT_EXPENSE")) > 0 && (await account(o.orderId, "COMMISSION_PAYABLE")) < 0);
  await decide(o.d, "lose");
  const { processingFeeCents } = await db.marketPayment.findUniqueOrThrow({ where: { id: o.payment.id } });
  assert.equal(lost, 5500);
  assert.deepEqual([await owed(o.sub), ...(await sums(o.orderId, "PLATFORM_REVENUE", "DISCOUNT_EXPENSE", "COMMISSION_PAYABLE", "DISPUTE_EXPENSE"))], [0, 0, 0, 0, 1500 + processingFeeCents]);
  await checkLedger(assert, o.orderId);
});

test("two disputes for half each: the first gives back its share and the second the rest", { skip }, async () => {
  const o = await canceledThenDisputed({ reason: "fraudulent", amountCents: 3000 });
  await decide(o.d, "lose");
  assert.deepEqual([await owed(o.sub), await account(o.orderId, "PLATFORM_REVENUE")], [5046 - 2625, -375]);
  await decide(await openDispute(o, { reason: "fraudulent", amountCents: 3000 }), "lose");
  assert.deepEqual([await owed(o.sub), await account(o.orderId, "PLATFORM_REVENUE")], [0, 0]);
  await checkLedger(assert, o.orderId);
});

test("an order that wasn't canceled, or really was refunded, is booked as before", { skip }, async () => {
  const open = await sold(s);
  await decide(await openDispute(open, { reason: "fraudulent" }), "lose");
  assert.deepEqual([await owed(open.sub), await account(open.orderId, "PLATFORM_REVENUE"), (await closing(open.orderId)).length], [5046, -750, 0]);
  const back = await sold(s);
  await giveBack(s, back);
  const was = await owed(back.sub);
  await decide(await openDispute(back, { reason: "product_not_received" }), "lose");
  assert.deepEqual([await owed(back.sub), (await closing(back.orderId)).length], [was, 0]);
});

test("a refund Stripe made after all, on a canceled order that was closed by the loss, goes to an admin and isn't charged again", { skip }, async () => {
  const o = await canceledThenDisputed({ reason: "fraudulent" });
  await decide(o.d, "lose");
  // The simulated Stripe wouldn't make one here, so its list says it did.
  const made = { id: "re_sim_" + rnd(), amountCents: 6000, status: "succeeded", metadata: { marketRefundId: o.refundId, marketOrderId: o.orderId } };
  await quiet(() => refund.recoverRefunds({ ...s.gw, listRefunds: async () => ({ data: [made], hasMore: false }) }, o.payment));
  assert.deepEqual([await owed(o.sub), await account(o.orderId, "PLATFORM_REVENUE"), (await audits(o.refundId, "market.refund.unbooked")).length], [0, 0, 1]);
});

// ---- L2: a card fee whose event never came ----

const feeRows = (o) => db.marketLedgerEntry.findMany({ where: { journalId: "order:" + o.orderId + ":processing:" + o.payment.id } });
const feeOf = async (o) => (await db.marketPayment.findUniqueOrThrow({ where: { id: o.payment.id } })).processingFeeCents;

test("the daily job books a card fee whose event was lost, once, also on a refunded order", { skip }, async () => {
  const o = await paid(s, { who: await user(), feePending: true });
  assert.equal((await giveBack(s, o)).state, "done");
  // Payments that other tests left without a fee belong to a Stripe that's gone, so only this one is counted on.
  const run = () => quiet(() => feesLib.settleMissingFees(gw, { limit: 5000, budgetMs: 60_000 }));
  assert.ok((await run()).pending >= 1);
  assert.deepEqual([await feeOf(o), (await feeRows(o)).length], [null, 0], "Stripe doesn't know it yet");
  await sim.reportSimulatedFee(s.store, o.payment.stripePaymentIntentId);
  // A live Stripe never looks at a simulated payment.
  await quiet(() => feesLib.settleMissingFees(async () => ({ ...s.gw, kind: "live" }), { limit: 5000 }));
  assert.equal(await feeOf(o), null);
  assert.equal((await run()).settled, 1);
  const rows = await feeRows(o);
  assert.deepEqual([await feeOf(o), rows.length, await account(o.orderId, "PLATFORM_CASH"), await owed(o.sub)], [204, 2, 5796, -204]);
  assert.equal((await run()).settled, 0);
  assert.deepEqual(await feeRows(o), rows);
  assert.equal((await audits(o.payment.id, "market.payment.fee_settled")).length, 1);
  await checkLedger(assert, o.orderId);
});

test("a run stops at its limit or when its time is up, and one broken payment doesn't stop it", { skip }, async () => {
  await db.marketPayment.updateMany({ where: { status: "PAID", processingFeeCents: null }, data: { processingFeeCents: 0 } });
  const [a, b] = [await paid(s, { feePending: true }), await paid(s, { feePending: true })];
  await sim.reportSimulatedFee(s.store, b.payment.stripePaymentIntentId);
  const broken = { ...s.gw, retrievePaymentIntentFees: async (id) => { if (id === a.payment.stripePaymentIntentId) throw timeout(); return s.gw.retrievePaymentIntentFees(id); } };
  const run = (opts) => quiet(() => feesLib.settleMissingFees(async () => broken, opts));
  assert.deepEqual(await quiet(() => feesLib.settleMissingFees(async () => ({ ...s.gw, kind: "live" }))), { settled: 0, pending: 0, failed: 0, more: false }, "the other Stripe mode's payments aren't looked at");
  assert.deepEqual(await run({ budgetMs: 0 }), { settled: 0, pending: 0, failed: 0, more: true });
  assert.deepEqual(await run({ limit: 1 }), { settled: 0, pending: 0, failed: 1, more: true });
  assert.deepEqual(await run(), { settled: 1, pending: 0, failed: 1, more: false });
  assert.deepEqual([await feeOf(a), await feeOf(b)], [null, 204]);
  await sim.reportSimulatedFee(s.store, a.payment.stripePaymentIntentId);
  assert.equal((await quiet(() => feesLib.settleMissingFees(gw))).settled, 1);
  // Nothing is missing now, so Stripe isn't asked for.
  assert.deepEqual(await feesLib.settleMissingFees(async () => { throw new Error("not needed"); }), { settled: 0, pending: 0, failed: 0, more: false });
});
