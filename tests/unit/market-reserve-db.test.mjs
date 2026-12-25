// Reserves, hold reasons and the payout pause (SP-M5a-2) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import {
  DAY, account, api, audits, base, by, checkLedger, db, fulfil, giveBack, holds, owed, paid, pay, payout, plainAdmin, prepare, quiet, refund, reversals, rnd, shop, skip, sold, stripe, superAdmin, sweep, timeout, transfers,
} from "./_market-money.mjs";

let reserve, pause, money, transferLib;
before(async () => {
  await prepare();
  if (skip) return;
  reserve = loadServer("src/lib/market/reserve.ts", base);
  pause = loadServer("src/lib/market/payout-pause.ts", base);
  money = loadServer("src/lib/market/seller-money.ts", base);
  transferLib = loadServer("src/lib/market/transfers.ts", base);
  await clean();
});
after(disconnect);
const POLICIES = { "reserves.newSellerBps": "1000", "reserves.releaseDays": "90" };
const clean = () => db.setting.deleteMany({ where: { OR: [{ key: { startsWith: "market.policy." } }, { key: "market.payoutsPaused" }] } });
afterEach(async () => { if (!skip) await clean(); });
const setPolicy = async (values = POLICIES) => { for (const [k, value] of Object.entries(values)) await db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } }); };

const TERMS = { reserveBps: 1000, reserveReleaseDays: 90 };
/** A New seller whose own terms name a reserve. */
async function newShop(terms = TERMS, seller = {}) {
  const sh = await shop();
  await db.commercialTerms.create({ data: { scope: "SELLER", scopeRef: sh.seller.id, version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", ...terms } });
  if (Object.keys(seller).length) await db.seller.update({ where: { id: sh.seller.id }, data: seller });
  return sh;
}
// 5,000 + 1,000 shipping - 750 fee - 204 card fee = 5,046 owed. The item's own net is 4,046, so the reserve is 404.
const [OWED, KEPT] = [5046, 404];
const make = async (s, terms, seller) => sold(s, { shops: [await newShop(terms, seller)] });
const row = (o) => db.marketSellerReserve.findUnique({ where: { subOrderId: o.sub } });
const inReserve = async (o) => 0 - (await account(o.orderId, "SELLER_RESERVE"));
const due = (o) => db.marketSellerReserve.update({ where: { subOrderId: o.sub }, data: { releaseAt: new Date(Date.now() - 1000) } });
const release = (now = new Date()) => reserve.releaseDueReserves({ now, by: "system", limit: 500, stopAt: Date.now() + 60_000 });
const lineOf = async (o) => (await db.marketOrderLine.findFirst({ where: { subOrderId: o.sub } })).id;
const sentSum = async (o) => (await transfers(o.sub)).filter((t) => t.status === "SENT").reduce((n, t) => n + t.amountCents, 0);
const place = (o, reason, refId) => db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: o.sub, reason, refId, note: "Test", by: "system", now: new Date() }));

test("the first payout keeps the reserve, the rest is sent, and when it's due it goes out from the same charge", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  assert.equal(await owed(o.sub), OWED);
  assert.deepEqual(await pay(s, o.sub), { state: "paid", reason: null, sentCents: OWED - KEPT, offsetCents: 0 });
  const r = await row(o);
  const part = await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } });
  assert.deepEqual([r.heldCents, r.consumedCents, r.releasedCents, r.status, r.simulated], [KEPT, 0, 0, "HELD", true]);
  assert.equal(r.releaseAt.getTime(), part.payoutEligibleAt.getTime() + 90 * DAY);
  assert.equal(part.status, "COMPLETED");
  assert.deepEqual([await owed(o.sub), await inReserve(o)], [0, KEPT]);
  assert.equal((await audits(r.id, "market.reserve.held")).length, 1);
  // Nothing more to send, and no second reserve.
  assert.equal((await pay(s, o.sub)).state, "closed");
  assert.equal(await inReserve(o), KEPT);

  await release(new Date(r.releaseAt.getTime() - 1));
  assert.equal((await row(o)).status, "HELD", "one millisecond early");
  await due(o);
  const report = await sweep(s);
  assert.ok(report.reservesReleased >= 1 && report.reservesReleasedCents >= KEPT);
  assert.deepEqual([(await row(o)).status, (await row(o)).releasedCents, await owed(o.sub), await inReserve(o)], ["RELEASED", KEPT, 0, 0]);
  const sent = await transfers(o.sub);
  assert.deepEqual(sent.map((t) => [t.amountCents, t.usesSourceCharge]), [[OWED - KEPT, true], [KEPT, true]]);
  assert.ok(s.made("createTransfer").filter((c) => c.input.metadata.marketSubOrderId === o.sub).every((c) => c.input.sourceTransactionId === o.payment.stripeChargeId));
  assert.ok((await sentSum(o)) <= o.payment.totalCents);
  assert.equal((await audits(r.id, "market.reserve.released")).length, 1);
  await release();
  assert.equal(await owed(o.sub), 0, "released once");
  await checkLedger(assert, o.orderId);
});

test("a reserve needs the terms, both policy values and a New seller", { skip }, async () => {
  const s = stripe();
  const none = async (o, why) => {
    assert.equal((await pay(s, o.sub)).sentCents, OWED, why);
    assert.equal(await row(o), null, why);
  };
  await none(await make(s), "no policy at all");
  await setPolicy({ "reserves.newSellerBps": "1000" });
  await none(await make(s), "no release time in the policy");
  await clean();
  await setPolicy({ "reserves.releaseDays": "90" });
  await none(await make(s), "no rate in the policy");
  await setPolicy({ ...POLICIES, "reserves.newSellerBps": "lots" });
  await none(await make(s), "a policy value that can't be read");
  await setPolicy();
  await none(await make(s, { reserveReleaseDays: 90 }), "no rate in the terms");
  await none(await make(s, { reserveBps: 1000 }), "no release time in the terms");
  await none(await sold(s), "terms from before");
  await none(await make(s, TERMS, { tier: "TRUSTED" }), "not a New seller");
  // Both set and different: the policy's number is used.
  await setPolicy({ "reserves.newSellerBps": "500", "reserves.releaseDays": "30" });
  const o = await make(s);
  await pay(s, o.sub);
  const r = await row(o);
  assert.equal(r.heldCents, 202);
  assert.equal(r.releaseAt.getTime(), (await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } })).payoutEligibleAt.getTime() + 30 * DAY);
});

/** Straight into the ledger: above zero the seller owes it, below zero we do. */
const adjust = async (o, cents) => {
  const id = "test:" + rnd();
  const e = { journalId: id, type: "ADJUSTMENT", orderId: o.orderId, subOrderId: o.sub, sellerId: o.seller.id, simulated: true };
  await db.marketLedgerEntry.createMany({ data: [{ ...e, idempotencyKey: id + "#0", account: "SELLER_PAYABLE", amountCents: cents }, { ...e, idempotencyKey: id + "#1", account: "PROCESSING_EXPENSE", amountCents: -cents }] });
};

test("turning the policy on doesn't reach back to a part that already had its first payout", { skip }, async () => {
  const s = stripe();
  const o = await make(s);
  await pay(s, o.sub);
  await setPolicy();
  await adjust(o, -500);
  assert.equal((await pay(s, o.sub)).sentCents, 500);
  assert.equal(await row(o), null);
});

test("a first payout that all went to an older debt still counts as the first", { skip }, async () => {
  const s = stripe();
  const sh = await newShop();
  const [old, o] = [await sold(s, { shops: [sh] }), await sold(s, { shops: [sh] })];
  await pay(s, old.sub);
  await adjust(old, OWED);
  assert.deepEqual(await pay(s, o.sub), { state: "paid", reason: null, sentCents: 0, offsetCents: OWED });
  assert.equal((await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } })).status, "COMPLETED");
  await setPolicy();
  await adjust(o, -500);
  assert.equal((await pay(s, o.sub)).sentCents, 500);
  assert.equal(await row(o), null);
});

test("a part that was paid but not closed yet has had its first payout too", { skip }, async () => {
  const s = stripe();
  const o = await make(s);
  const at = { subOrderId: o.sub, now: new Date(), by: "system" };
  // The run stops right after Stripe's answer.
  const { transferIds: [id] } = await transferLib.planPayout(at);
  assert.equal(await transferLib.sendTransfer(s.gw, id, { ...at, resumed: false }), "sent");
  assert.equal((await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } })).status, "DELIVERED");
  await setPolicy();
  await adjust(o, -500);
  assert.equal((await pay(s, o.sub)).sentCents, 500);
  assert.equal(await row(o), null);
});

test("a reserve is never more than what's payable", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await adjust(o, OWED - 246);
  assert.equal((await pay(s, o.sub)).sentCents, 0);
  assert.equal((await row(o)).heldCents, 246);
  assert.deepEqual([await owed(o.sub), await inReserve(o)], [0, 246]);
});

test("a refund uses no more of the reserve than the seller owes after it", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  await adjust(o, -50);
  // It costs the seller 85, and 50 of that comes off what we still owed them.
  await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 100 }] });
  assert.equal((await row(o)).consumedCents, 35);
  assert.deepEqual([await owed(o.sub), await inReserve(o), (await reversals(o.sub)).length], [0, KEPT - 35, 0]);
});

test("a release waits its turn behind whatever else is changing the order", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  await due(o);
  const { lockOrder } = loadServer("src/lib/market/order-changes.ts", base);
  let releasing;
  await db.$transaction(async (tx) => {
    await lockOrder(tx, o.orderId);
    await holds.placePayoutHold(tx, { subOrderId: o.sub, reason: "CASE", refId: "case_9", note: "Test", by: "system", now: new Date() });
    releasing = release();
    await new Promise((r) => setTimeout(r, 750));
  }, { timeout: 20_000 });
  await releasing;
  assert.deepEqual([(await row(o)).status, await inReserve(o)], ["HELD", KEPT], "the hold was there first");
});

test("a refund takes what it cost and no more, even when the seller already owed something on the order", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  await adjust(o, 1000);
  await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 100 }] });
  assert.equal((await row(o)).consumedCents, 85);
  assert.equal((await reversals(o.sub)).length, 0);
  assert.equal(await owed(o.sub), -1000);
});

test("a reserve waits while a refund on the order isn't finished", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  const r = await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 100 }] });
  await due(o);
  await db.marketRefund.update({ where: { id: r.refundId }, data: { settledAt: null } });
  await release();
  assert.equal((await row(o)).status, "HELD");
  await db.marketRefund.update({ where: { id: r.refundId }, data: { settledAt: new Date() } });
  await release();
  assert.equal((await row(o)).status, "RELEASED");
});

test("a refund before the first payout makes the reserve smaller", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 1000 }] });
  const left = await owed(o.sub);
  assert.equal(left, OWED - 850);
  assert.equal((await pay(s, o.sub)).sentCents, left - 319);
  assert.equal((await row(o)).heldCents, 319);
  await checkLedger(assert, o.orderId);
});

test("a small refund is paid from the reserve alone, and only the rest is released", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  const r = await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 100 }] });
  assert.equal(r.state, "done");
  assert.deepEqual([r.preview.parts[0].reserveCents, r.preview.parts[0].takeBackCents, r.preview.parts[0].willOweCents], [85, 0, 0]);
  assert.equal((await reversals(o.sub)).length, 0);
  const after = await row(o);
  assert.deepEqual([after.consumedCents, after.status, await owed(o.sub), await inReserve(o)], [85, "HELD", 0, KEPT - 85]);
  assert.equal((await audits(after.id, "market.reserve.consumed")).length, 1);
  await due(o);
  await release();
  assert.deepEqual([(await row(o)).releasedCents, (await row(o)).status], [KEPT - 85, "RELEASED"]);
  assert.equal((await pay(s, o.sub)).sentCents, KEPT - 85);
  assert.equal(await sentSum(o), OWED - 85);
  assert.deepEqual([await owed(o.sub), await inReserve(o)], [0, 0]);
  await checkLedger(assert, o.orderId);
});

test("a full refund uses the reserve, then takes back the transfer, then leaves the card fee owed, to the cent", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  const r = await giveBack(s, o);
  assert.deepEqual([r.state, r.preview.parts[0].reserveCents, r.preview.parts[0].takeBackCents, r.preview.parts[0].willOweCents], ["done", KEPT, OWED - KEPT, 204]);
  assert.deepEqual((await reversals(o.sub)).map((v) => [v.amountCents, v.status]), [[OWED - KEPT, "SENT"]]);
  assert.deepEqual([(await row(o)).consumedCents, (await row(o)).status, await inReserve(o), await owed(o.sub)], [KEPT, "CONSUMED", 0, -204]);
  assert.equal((await db.marketPayment.findUniqueOrThrow({ where: { id: o.payment.id } })).refundedCents, o.payment.totalCents);
  await due(o);
  await release();
  assert.equal((await row(o)).releasedCents, 0);
  // The rest comes out of the seller's next order, after that one's own reserve.
  const next = await sold(s, { shops: [o.sellers[0]] });
  assert.deepEqual(await pay(s, next.sub), { state: "paid", reason: null, sentCents: OWED - KEPT - 204, offsetCents: 204 });
  assert.equal(await owed(o.sub), 0);
  await checkLedger(assert, o.orderId, next.orderId);
});

test("with the card fee on us, a full refund leaves the seller owing nothing", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  await giveBack(s, o, { waive: true });
  assert.deepEqual([await owed(o.sub), await inReserve(o), (await row(o)).status], [0, 0, "CONSUMED"]);
  await checkLedger(assert, o.orderId);
});

test("a refund cut off after the reserve was used carries on without using it twice", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  const r = await giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 2000 }] });
  assert.equal(r.state, "finishing");
  assert.equal((await row(o)).consumedCents, KEPT);
  s.fault = null;
  assert.equal((await quiet(() => refund.runRefund(s.gw, r.refundId, { resumed: true, by: "system" }))).state, "done");
  assert.deepEqual([(await row(o)).consumedCents, await owed(o.sub)], [KEPT, 0]);
  assert.deepEqual((await reversals(o.sub)).map((v) => v.amountCents), [1700 - KEPT]);
  await checkLedger(assert, o.orderId);
});

test("one cost uses the reserve once, however often it's asked", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  const use = (ref, cents) => db.$transaction((tx) => reserve.consumeReserve(tx, { subOrderId: o.sub, ref, cents, by: "system" }));
  assert.equal(await use("dispute:dp_1", 100), 100);
  assert.equal(await use("dispute:dp_1", 300), 100);
  assert.equal(await use("dispute:dp_2", 0), 0);
  assert.equal(await use("dispute:dp_2", -50), 0);
  assert.equal(await use("dispute:dp_2", 9999), KEPT - 100);
  assert.equal(await use("dispute:dp_3", 1), 0);
  assert.equal(await inReserve(o), 0);
  await checkLedger(assert, o.orderId);
});

test("the database refuses a reserve that gives out more than it has", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await pay(s, o.sub);
  const set = (data) => db.marketSellerReserve.update({ where: { subOrderId: o.sub }, data });
  await assert.rejects(set({ consumedCents: KEPT, releasedCents: 1, status: "CONSUMED" }), /MarketSellerReserve_amounts/);
  await assert.rejects(set({ consumedCents: -1 }), /MarketSellerReserve_amounts/);
  await assert.rejects(set({ status: "RELEASED" }), /MarketSellerReserve_open_while_left/);
  await assert.rejects(set({ consumedCents: KEPT }), /MarketSellerReserve_open_while_left/);
});

test("two reasons, one released: the other still holds the payout and the reserve", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await place(o, "CASE", "case_1");
  await place(o, "FRAUD_WARNING", "issfr_1");
  assert.equal(await place(o, "CASE", "case_1"), false);
  const open = () => db.marketPayoutHold.findMany({ where: { subOrderId: o.sub, releasedAt: null }, orderBy: { placedAt: "asc" } });
  const [first, second] = await open();
  await holds.releaseHold({ holdId: first.id, note: "The case is closed", by: by() });
  assert.deepEqual((await open()).map((h) => h.id), [second.id]);
  assert.equal((await pay(s, o.sub)).reason, "held");
  assert.equal(await row(o), null, "nothing is kept back while it's held");
  const seen = await payout.loadHeldMoney({ reason: "FRAUD_WARNING" });
  assert.ok(seen.holds.every((h) => h.reason === "FRAUD_WARNING") && seen.holds.some((h) => h.id === second.id));
  assert.ok(seen.byReason.find((r) => r.reason === "FRAUD_WARNING").count >= 1);
  await holds.releaseHold({ holdId: second.id, note: "The payment is fine", by: by() });
  assert.equal((await audits(second.id, "market.payout.hold_placed")).length, 1);
  assert.equal((await audits(second.id, "market.payout.hold_released")).length, 1);
  assert.equal((await pay(s, o.sub)).state, "paid");
  // The reserve is there for exactly this, so a hold keeps it past its date.
  await due(o);
  await place(o, "CHARGEBACK", "dp_1");
  await release();
  assert.equal((await row(o)).status, "HELD");
  const [dispute] = await open();
  await holds.releaseHold({ holdId: dispute.id, note: "The dispute was won", by: by() });
  await release();
  assert.equal((await row(o)).status, "RELEASED");
});

test("while payouts are paused nothing is sent or released, and refunds still work", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const [paidOut, waiting] = [await make(s), await make(s)];
  await pay(s, paidOut.sub);
  await due(paidOut);
  const before = s.made("createTransfer").length;
  const last = await payout.lastSweepAt();
  await pause.setPayoutsPaused({ paused: true, reason: "Checking a mistake", by: by() });

  assert.deepEqual(await pay(s, waiting.sub), { state: "skipped", reason: "payouts_paused", sentCents: 0, offsetCents: 0 });
  assert.equal(await row(waiting), null);
  const report = await sweep(s);
  assert.deepEqual([report.paused, report.payoutsRan, report.paid, report.reservesReleased], [true, false, 0, 0]);
  await release();
  assert.equal((await row(paidOut)).status, "HELD");
  assert.equal(s.made("createTransfer").length, before);
  assert.deepEqual(await payout.lastSweepAt(), last, "the missed payout day is caught up afterwards");

  const r = await giveBack(s, paidOut, { lines: [{ lineId: await lineOf(paidOut), cents: 2000 }] });
  assert.equal(r.state, "done");
  assert.deepEqual((await reversals(paidOut.sub)).map((v) => [v.amountCents, v.status]), [[1700 - KEPT, "SENT"]]);

  const shown = await payout.loadPayoutConsole();
  assert.deepEqual([shown.pause.reason, shown.pause.by], ["Checking a mistake", superAdmin.email]);
  await pause.setPayoutsPaused({ paused: false, reason: "All sorted out", by: by() });
  assert.equal((await payout.loadPayoutConsole()).pause, null);
  assert.equal((await pay(s, waiting.sub)).state, "paid");
  await checkLedger(assert, paidOut.orderId, waiting.orderId);
});

test("a pause catches a transfer that was planned but not sent yet, and it's only given up on once it's old", { skip }, async () => {
  const s = stripe();
  const o = await make(s);
  const at = { subOrderId: o.sub, now: new Date(), by: "system" };
  const { transferIds: [id] } = await transferLib.planPayout(at);
  const status = async () => (await transfers(o.sub)).map((t) => [t.id, t.status]);
  await pause.setPayoutsPaused({ paused: true, reason: "Stop everything", by: by() });
  assert.equal(await transferLib.sendTransfer(s.gw, id, { ...at, resumed: false }), "waiting");
  await sweep(s);
  assert.deepEqual(await status(), [[id, "PENDING"]], "another run may still be asking for it");
  // Too old for that, and Stripe doesn't have it.
  await db.marketTransfer.update({ where: { id }, data: { createdAt: new Date(Date.now() - DAY) } });
  await sweep(s);
  assert.equal(s.made("createTransfer").length, 0);
  assert.deepEqual(await status(), [[id, "FAILED"]]);
  assert.match((await transfers(o.sub))[0].failure, /paused/);
  await pause.setPayoutsPaused({ paused: false, reason: "Start again", by: by() });
  assert.equal((await pay(s, o.sub)).sentCents, OWED);
});

test("a short pause doesn't lose the planned transfer: the same one is sent afterwards", { skip }, async () => {
  const s = stripe();
  const o = await make(s);
  const at = { subOrderId: o.sub, now: new Date(), by: "system" };
  const { transferIds: [id] } = await transferLib.planPayout(at);
  await pause.setPayoutsPaused({ paused: true, reason: "Stop everything", by: by() });
  await transferLib.sendTransfer(s.gw, id, { ...at, resumed: false });
  await pause.setPayoutsPaused({ paused: false, reason: "Start again", by: by() });
  await pay(s, o.sub);
  assert.deepEqual((await transfers(o.sub)).map((t) => [t.id, t.status, t.amountCents]), [[id, "SENT", OWED]]);
  assert.equal(await owed(o.sub), 0);
});

test("a pause while another run is already asking Stripe for the transfer never pays it twice", { skip }, async () => {
  const s = stripe();
  const o = await make(s);
  const at = { subOrderId: o.sub, now: new Date(), by: "system" };
  // Run A plans it. Run B picks it up, Stripe makes it, and the answer gets lost.
  const { transferIds: [id] } = await transferLib.planPayout(at);
  s.fault = ({ name, when }) => { if (name === "createTransfer" && when === "after") throw timeout(); };
  assert.equal(await quiet(() => transferLib.sendTransfer(s.gw, id, { ...at, resumed: true })), "waiting");
  s.fault = null;
  await pause.setPayoutsPaused({ paused: true, reason: "Stop everything", by: by() });
  assert.equal(await transferLib.sendTransfer(s.gw, id, { ...at, resumed: false }), "waiting");
  assert.equal((await transfers(o.sub))[0].status, "PENDING");
  await pause.setPayoutsPaused({ paused: false, reason: "Start again", by: by() });
  await pay(s, o.sub);
  await sweep(s);
  const { transferGroup } = await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } });
  const atStripe = (await s.gw.listTransfers({ transferGroup, limit: 100 })).data;
  assert.deepEqual(atStripe.map((t) => t.amountCents), [OWED]);
  assert.ok(atStripe.reduce((n, t) => n + t.amountCents, 0) <= o.payment.totalCents);
  assert.deepEqual((await transfers(o.sub)).map((t) => [t.id, t.status]), [[id, "SENT"]]);
  assert.equal(await owed(o.sub), 0);
  await checkLedger(assert, o.orderId);
});

test("a pause halfway through a run leaves the rest for the next run", { skip }, async () => {
  const s = stripe();
  await make(s);
  await make(s);
  const last = await payout.lastSweepAt();
  let [first, pausing] = [true, null];
  s.fault = ({ name, when }) => { if (name === "createTransfer" && when === "after" && first) { first = false; pausing = pause.setPayoutsPaused({ paused: true, reason: "Stop now please", by: by() }); } };
  // The pause is waited for before the run asks again.
  const real = s.gw.createTransfer;
  const report = await quiet(() => payout.runPayoutSweep({ force: true, limit: 500, loadGateway: async () => ({ ...s.gw, createTransfer: async (i) => { const out = await real(i); await pausing; return out; } }) }));
  assert.equal(report.paused, true);
  assert.equal(report.paid, 1);
  assert.deepEqual(await payout.lastSweepAt(), last);
});

test("only a Super Admin can pause, and always with a reason that's kept", { skip }, async () => {
  const send = (as, body) => api("admin/market/payouts/pause", { as, body });
  assert.equal((await send(null, { paused: true, reason: "Because I can" })).code, 403);
  assert.equal((await send(plainAdmin, { paused: true, reason: "Because I can" })).code, 403);
  assert.equal((await send(superAdmin, { paused: true, reason: "no" })).code, 400);
  assert.equal((await send(superAdmin, { paused: true })).code, 400);
  assert.equal(await pause.arePayoutsPaused(), false);
  const count = async (action) => (await audits("market.payoutsPaused", action)).length;
  const [paused, resumed] = [await count("market.payout.paused"), await count("market.payout.resumed")];
  // The flags module is a stand-in here, so the route gets one that can be cleared.
  const flags = base["@/lib/market/flags"];
  flags.clearMarketFlagCache = () => {};
  const ok = await send(superAdmin, { paused: true, reason: "Checking a mistake" });
  assert.deepEqual([ok.code, ok.body.pause.reason], [200, "Checking a mistake"]);
  assert.equal((await send(superAdmin, { paused: true, reason: "Checking again" })).code, 409);
  assert.equal((await send(superAdmin, { paused: false, reason: "" })).code, 400);
  assert.equal((await send(superAdmin, { paused: false, reason: "It was fine" })).code, 200);
  assert.deepEqual([await count("market.payout.paused"), await count("market.payout.resumed")], [paused + 1, resumed + 1]);
  const [entry] = (await audits("market.payoutsPaused", "market.payout.resumed")).slice(-1);
  assert.equal(entry.actorId, superAdmin.id);
  assert.equal((await api("admin/market/payouts/holds", { as: null, method: "GET" })).code, 403);
  assert.equal((await api("admin/market/payouts/holds", { as: plainAdmin, method: "GET" })).code, 200);
});

test("runs at the same time never send or release more than is there", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const o = await make(s);
  await Promise.all(Array.from({ length: 5 }, () => pay(s, o.sub).catch(() => null)));
  await pay(s, o.sub);
  assert.equal(await sentSum(o), OWED - KEPT);
  assert.equal(await db.marketSellerReserve.count({ where: { subOrderId: o.sub } }), 1);
  await due(o);
  await Promise.all([...Array.from({ length: 4 }, () => release()), ...Array.from({ length: 4 }, () => pay(s, o.sub).catch(() => null))]);
  await pay(s, o.sub);
  assert.equal(await sentSum(o), OWED);
  assert.ok((await transfers(o.sub)).filter((t) => t.usesSourceCharge && t.status !== "FAILED").reduce((n, t) => n + t.amountCents, 0) <= o.payment.totalCents);
  assert.deepEqual([await owed(o.sub), await inReserve(o)], [0, 0]);
  await checkLedger(assert, o.orderId);
});

test("a release and a refund at the same time still add up", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  for (let i = 0; i < 4; i++) {
    const o = await make(s);
    await pay(s, o.sub);
    await due(o);
    await Promise.all([release(), giveBack(s, o, { lines: [{ lineId: await lineOf(o), cents: 200 }] }), release()]);
    await release();
    await pay(s, o.sub);
    const back = (await reversals(o.sub)).reduce((n, v) => n + v.amountCents, 0);
    assert.equal((await sentSum(o)) - back, OWED - 170);
    assert.deepEqual([await owed(o.sub), await inReserve(o)], [0, 0]);
    await checkLedger(assert, o.orderId);
  }
});

test("the new seller's extra wait follows the terms and the policy, and is saved with the delivery", { skip }, async () => {
  const s = stripe();
  const days = async (terms) => {
    const o = await paid(s, { shops: [await newShop(terms, { activatedAt: new Date() })] });
    await db.marketSubOrder.update({ where: { id: o.sub }, data: { status: "SHIPPED", shippedAt: new Date(), carrier: "UPS", trackingNumber: "1Z999" } });
    await fulfil.markDeliveredByAdmin({ orderId: o.orderId, subOrderId: o.sub, reason: "The buyer called", by: by() });
    const x = await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } });
    return (x.payoutEligibleAt - x.deliveredAt) / DAY;
  };
  assert.equal(await days({ holdDaysNewSeller: 10 }), 14, "policy not set");
  await setPolicy({ "holds.newSellerDays": "10" });
  assert.equal(await days({ holdDaysNewSeller: 10 }), 17);
  assert.equal(await days({}), 14, "not in the terms");
  await setPolicy({ "holds.newSellerDays": "7" });
  assert.equal(await days({ holdDaysNewSeller: 7 }), 14, "the recommended value gives the approved 14 days");
});

test("the seller sees what's kept back, why and until when, and no admin notes", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const sh = await newShop();
  const [a, b] = [await sold(s, { shops: [sh] }), await sold(s, { shops: [sh] })];
  await pay(s, a.sub);
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: b.sub, reason: "MANUAL", note: "Secret admin note", by: "system", now: new Date() }));
  const partA = await money.loadSellerPartMoney(a.sub);
  assert.deepEqual([partA.sentCents, partA.owedCents, partA.reserve], [OWED - KEPT, 0, { cents: KEPT, releaseAt: (await row(a)).releaseAt.toISOString() }]);
  const partB = await money.loadSellerPartMoney(b.sub);
  assert.deepEqual([partB.owedCents, partB.wait, partB.holds, partB.reserve], [OWED, "on_hold", ["MANUAL"], null]);
  const held = await money.loadSellerHeldMoney(sh.seller.id);
  assert.deepEqual(held.totals, [{ simulated: true, onHoldCents: OWED, reserveCents: KEPT }]);
  assert.deepEqual([held.rows.length, held.more], [2, false]);
  assert.doesNotMatch(JSON.stringify([partB, held]), /Secret/);
  assert.deepEqual((await money.loadSellerHeldMoney((await shop()).seller.id)).rows, []);
});

test("test money and real money are never added together", { skip }, async () => {
  const s = stripe();
  await setPolicy();
  const sh = await newShop();
  const [a, b, c] = [await sold(s, { shops: [sh] }), await sold(s, { shops: [sh] }), await sold(s, { shops: [sh] })];
  await pay(s, a.sub);
  await pay(s, b.sub);
  await place(c, "CASE", "case_1");
  const before = await payout.loadHeldMoney();
  // No live Stripe in tests, so two of the orders are only labeled as real.
  for (const o of [b, c]) await db.marketOrder.update({ where: { id: o.orderId }, data: { simulated: false } });
  await db.marketSellerReserve.update({ where: { subOrderId: b.sub }, data: { simulated: false } });
  try {
    const held = await money.loadSellerHeldMoney(sh.seller.id);
    assert.deepEqual(held.totals, [{ simulated: false, onHoldCents: OWED, reserveCents: KEPT }, { simulated: true, onHoldCents: 0, reserveCents: KEPT }]);
    assert.deepEqual(held.rows.filter((r) => r.simulated).map((r) => r.subOrderId), [a.sub]);
    const total = (h, simulated) => h.reserveTotals.find((t) => t.simulated === simulated) ?? { count: 0, cents: 0 };
    const after = await payout.loadHeldMoney();
    assert.equal(after.reserveCount, before.reserveCount);
    assert.deepEqual([total(after, false).count - total(before, false).count, total(after, false).cents - total(before, false).cents], [1, KEPT]);
    assert.deepEqual([total(after, true).count - total(before, true).count, total(after, true).cents - total(before, true).cents], [-1, -KEPT]);
  } finally {
    for (const o of [b, c]) await db.marketOrder.update({ where: { id: o.orderId }, data: { simulated: true } });
    await db.marketSellerReserve.update({ where: { subOrderId: b.sub }, data: { simulated: true } });
  }
});

test("before the first payout a new seller is told what may be kept back, and only while it would be", { skip }, async () => {
  const s = stripe();
  const text = loadServer("src/lib/market/order-text.ts", base);
  const estimate = async (o) => (await money.loadSellerPartMoney(o.sub)).reserveEstimate;
  const o = await paid(s, { shops: [await newShop()] });
  assert.equal(await estimate(o), null, "policy not set");
  await setPolicy({ "reserves.newSellerBps": "1000" });
  assert.equal(await estimate(o), null, "half a policy");
  await setPolicy();
  assert.deepEqual(await estimate(o), { cents: KEPT, releaseDays: 90 }, "not delivered yet");
  assert.match(text.sellerReserveEstimateText(await estimate(o)), /\$4\.04 .*reserve.* 90 days/);
  assert.equal(await estimate(await sold(s)), null, "no reserve in the terms");
  assert.equal(await estimate(await make(s, TERMS, { tier: "TRUSTED" })), null, "not a New seller");
  const sent = await make(s);
  assert.deepEqual(await estimate(sent), { cents: KEPT, releaseDays: 90 });
  await adjust(sent, OWED - 246);
  assert.equal((await estimate(sent)).cents, 246, "no more than what's owed");
  await adjust(sent, 246 - OWED);
  // The estimate is what the payout then keeps, and after that there's nothing left to estimate.
  await pay(s, sent.sub);
  assert.equal((await row(sent)).heldCents, KEPT);
  await adjust(sent, -500);
  assert.equal(await estimate(sent), null);
  // Paid before the policy was set: too late for a reserve.
  await clean();
  const early = await make(s);
  await pay(s, early.sub);
  await setPolicy();
  await adjust(early, -500);
  assert.equal(await estimate(early), null);
});
