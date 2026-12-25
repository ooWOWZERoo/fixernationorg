// Payouts and holds (SP-M3d-1) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import {
  DAY, account, api, audits, by, checkLedger, code, db, deliver, holds, order, owed, paid, pay, payout, plainAdmin, prepare, refusal, rnd, shop, site, skip, sold, stripe, superAdmin, sweep, timeout, transfers, user,
} from "./_market-money.mjs";

before(prepare);
after(disconnect);
const KEY = "market.payout.lastSweepAt";
const setLast = (at) => (at ? db.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: at.toISOString() }, update: { value: at.toISOString() } }) : db.setting.deleteMany({ where: { key: KEY } }));
const part = (id) => db.marketSubOrder.findUniqueOrThrow({ where: { id } });
const hold = (subOrderId, reason, refId = "", note = "Test hold") => db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId, reason, refId, note, by: "system", now: new Date() }));
/** Puts an entry straight in the ledger, so a seller starts out owing us money. */
const debt = async (o, cents) => {
  const id = "test:" + rnd();
  const s = { journalId: id, type: "ADJUSTMENT", orderId: o.orderId, subOrderId: o.sub, sellerId: o.seller.id, simulated: true };
  await db.marketLedgerEntry.createMany({ data: [{ ...s, idempotencyKey: id + "#0", account: "SELLER_PAYABLE", amountCents: cents }, { ...s, idempotencyKey: id + "#1", account: "PROCESSING_EXPENSE", amountCents: -cents }] });
};

test("the worked example pays the seller 5,060, once, and the part is complete", { skip }, async () => {
  const s = stripe();
  const o = await sold(s, { promoCode: await code(500, "0.05") });
  assert.equal(await owed(o.sub), 5060);
  assert.deepEqual(await pay(s, o.sub), { state: "paid", reason: null, sentCents: 5060, offsetCents: 0 });
  const [t] = await transfers(o.sub);
  assert.equal(t.status, "SENT");
  const [{ input }] = s.made("createTransfer");
  assert.equal(input.sourceTransactionId, o.payment.stripeChargeId);
  assert.equal(input.transferGroup, (await order(o.orderId)).transferGroup);
  assert.equal(input.metadata.marketTransferId, t.id);
  assert.match(input.idempotencyKey, /transfer/);
  assert.equal(await owed(o.sub), 0);
  assert.equal((await part(o.sub)).status, "COMPLETED");
  assert.equal((await audits(t.id, "market.transfer.sent")).length, 1);
  assert.equal((await pay(s, o.sub)).state, "closed");
  assert.equal(s.made("createTransfer").length, 1);
  await checkLedger(assert, o.orderId);
});

test("each thing that stops a payout stops it, and says so", { skip }, async () => {
  const s = stripe();
  const skips = async (o, reason) => {
    assert.deepEqual(await pay(s, o.sub), { state: "skipped", reason, sentCents: 0, offsetCents: 0 });
  };
  const waiting = await paid(s);
  await skips(waiting, "wrong_status");
  await deliver(waiting.sub, { eligibleAt: new Date(Date.now() + DAY) });
  await skips(waiting, "not_yet");
  const suspended = await sold(s);
  await db.seller.update({ where: { id: suspended.seller.id }, data: { status: "SUSPENDED" } });
  await skips(suspended, "seller_not_active");
  await db.seller.update({ where: { id: suspended.seller.id }, data: { status: "ACTIVE", stripeTransfersActive: false } });
  await skips(suspended, "seller_not_ready");
  const noFee = await sold(s, { feePending: true });
  await skips(noFee, "fee_pending");
  assert.equal(s.made("createTransfer").length, 0);
});

test("one of two holds released leaves the order held, and an admin's hold never takes a dispute's with it", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  await hold(o.sub, "CHARGEBACK", "dp_1");
  await holds.placeManualHold({ subOrderId: o.sub, note: "Checking the seller", by: by() });
  await assert.rejects(holds.placeManualHold({ subOrderId: o.sub, note: "Checking again", by: by() }), (e) => e.code === "already_held");
  const rows = () => db.marketPayoutHold.findMany({ where: { subOrderId: o.sub }, orderBy: { reason: "asc" } });
  const manual = (await rows()).find((h) => h.reason === "MANUAL");
  await holds.releaseHold({ holdId: manual.id, note: "All good now", by: by() });
  const left = (await rows()).filter((h) => !h.releasedAt);
  assert.deepEqual(left.map((h) => h.reason), ["CHARGEBACK"]);
  assert.equal((await pay(s, o.sub)).reason, "held");
  await assert.rejects(holds.releaseHold({ holdId: manual.id, note: "All good now", by: by() }), (e) => e.code === "already_released");
  await holds.releaseHold({ holdId: left[0].id, note: "The dispute was won", by: by() });
  assert.equal((await pay(s, o.sub)).state, "paid");
  const [entry] = await audits(manual.id, "market.payout.hold_released");
  assert.equal(entry.userId ?? entry.actorId, superAdmin.id);
});

test("the review note goes only with the last review hold, and other holds stay", { skip }, async () => {
  const s = stripe();
  const o = await paid(s, { shops: [await shop(), await shop()] });
  await db.marketOrder.update({ where: { id: o.orderId }, data: { reviewReason: "Look at this" } });
  for (const x of o.subs) await hold(x.id, "SELLER_REVIEW", "r1", "Look at this");
  await hold(o.sub, "CHARGEBACK", "dp_2");
  const review = await db.marketPayoutHold.findMany({ where: { reason: "SELLER_REVIEW", subOrder: { orderId: o.orderId } } });
  await holds.releaseHold({ holdId: review[0].id, note: "First one is fine", confirmed: true, by: by() });
  assert.equal((await order(o.orderId)).reviewReason, "Look at this");
  await holds.finishReview({ orderId: o.orderId, note: "Second one too", confirmed: true, by: by() });
  assert.equal((await order(o.orderId)).reviewReason, null);
  const [cleared] = await audits(o.orderId, "market.order.review_cleared");
  assert.match(JSON.stringify(cleared), /Look at this/);
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: o.sub, releasedAt: null } }), 1);
  await assert.rejects(holds.finishReview({ orderId: o.orderId, note: "Once more", confirmed: true, by: by() }), (e) => e.code === "nothing_to_review");
});

test("what a seller owes is taken from the next payout first, oldest order first", { skip }, async () => {
  const s = stripe();
  const sh = await shop();
  const [a, b, c] = [await paid(s, { shops: [sh] }), await paid(s, { shops: [sh] }), await sold(s, { shops: [sh] })];
  for (const [o, cents] of [[a, 300], [b, 4900]]) {
    await debt(o, cents + (await owed(o.sub)));
    assert.equal(await owed(o.sub), -cents);
  }
  const start = await owed(c.sub);
  assert.deepEqual(await pay(s, c.sub), { state: "paid", reason: null, sentCents: start - 5200 > 0 ? start - 5200 : 0, offsetCents: Math.min(start, 5200) });
  assert.equal(await owed(a.sub), 0);
  assert.equal(await owed(c.sub), 0);
  assert.equal(await owed(b.sub), Math.min(0, start - 5200));
  await checkLedger(assert, c.orderId);
});

test("a debt bigger than the payout takes all of it, and nothing is sent", { skip }, async () => {
  const s = stripe();
  const sh = await shop();
  const [a, c] = [await paid(s, { shops: [sh] }), await sold(s, { shops: [sh] })];
  await debt(a, 100_000);
  const before = await owed(a.sub);
  const earned = await owed(c.sub);
  assert.deepEqual(await pay(s, c.sub), { state: "paid", reason: null, sentCents: 0, offsetCents: earned });
  assert.equal(await owed(a.sub), before + earned);
  assert.equal(s.made("createTransfer").length, 0);
  assert.equal((await part(c.sub)).status, "COMPLETED");
  const console_ = await payout.loadPayoutConsole();
  assert.equal(console_.debts.find((d) => d.subOrderId === a.sub)?.cents, -(before + earned));
});

test("more than the charge can carry goes out as two transfers", { skip }, async () => {
  const s = stripe();
  // A big discount we pay for: the buyer paid less than the seller earned.
  const o = await sold(s, { promoCode: await code(3000) });
  const total = await owed(o.sub);
  assert.ok(total > o.payment.totalCents);
  assert.equal((await pay(s, o.sub)).sentCents, total);
  const sent = await transfers(o.sub);
  assert.deepEqual(sent.map((t) => [t.amountCents, t.usesSourceCharge]).sort((x, y) => y[0] - x[0]), [[o.payment.totalCents, true], [total - o.payment.totalCents, false]]);
  assert.deepEqual(s.made("createTransfer").map((c) => c.input.sourceTransactionId === null).sort(), [false, true]);
  await checkLedger(assert, o.orderId);
});

test("a refused transfer is kept as failed, admins hear about it once, and it's tried again", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const total = await owed(o.sub);
  s.fault = ({ when }) => { if (when === "before") throw refusal("balance_insufficient"); };
  assert.equal((await pay(s, o.sub)).state, "failed");
  assert.equal((await pay(s, o.sub)).state, "failed");
  assert.equal(await owed(o.sub), total);
  const link = "/admin/market/orders/" + o.orderId;
  assert.equal(await db.notification.count({ where: { userId: superAdmin.id, link, title: "A seller payout didn't go through" } }), 1);
  assert.match((await payout.loadPayoutConsole()).failed.find((f) => f.subOrderId === o.sub).failure, /enough money/);
  s.fault = null;
  assert.equal((await pay(s, o.sub)).sentCents, total);
  assert.deepEqual((await transfers(o.sub)).map((t) => t.status), ["FAILED", "FAILED", "SENT"]);
  assert.equal((await payout.loadPayoutConsole()).failed.some((f) => f.subOrderId === o.sub), false);
  await checkLedger(assert, o.orderId);
});

test("a transfer Stripe made just before we crashed is found by our id a day later, not sent again", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const total = await owed(o.sub);
  s.fault = ({ when }) => { if (when === "after") throw timeout(); };
  assert.equal((await pay(s, o.sub)).state, "waiting");
  assert.equal((await transfers(o.sub))[0].status, "PENDING");
  s.fault = null;
  await db.$executeRaw`UPDATE "MarketTransfer" SET "createdAt" = NOW() - INTERVAL '30 hours' WHERE "subOrderId" = ${o.sub}`;
  await sweep(s);
  assert.equal(s.made("createTransfer").filter((c) => c.input.metadata.marketSubOrderId === o.sub).length, 1, "asked Stripe for it twice");
  assert.deepEqual((await transfers(o.sub)).map((t) => [t.status, t.amountCents]), [["SENT", total]]);
  assert.equal(await owed(o.sub), 0);
  await checkLedger(assert, o.orderId);
});

test("a transfer Stripe never got is sent when it's looked up, unless the order changed", { skip }, async () => {
  const s = stripe();
  const [o, held] = [await sold(s), await sold(s)];
  s.fault = ({ when }) => { if (when === "before") throw timeout(); };
  assert.equal((await pay(s, o.sub)).state, "waiting");
  assert.equal((await pay(s, held.sub)).state, "waiting");
  await hold(held.sub, "MANUAL");
  s.fault = null;
  assert.equal((await pay(s, o.sub)).state, "closed");
  assert.equal(await owed(o.sub), 0);
  assert.equal((await pay(s, held.sub)).state, "waiting");
  await db.$executeRaw`UPDATE "MarketTransfer" SET "createdAt" = NOW() - INTERVAL '30 hours' WHERE "subOrderId" = ${held.sub}`;
  assert.equal((await pay(s, held.sub)).reason, "held");
  assert.deepEqual((await transfers(held.sub)).map((t) => t.status), ["FAILED"]);
  assert.ok((await owed(held.sub)) > 0);
});

test("sweeps at the same time pay once", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const total = await owed(o.sub);
  await Promise.all([1, 2, 3, 4, 5].map(() => pay(s, o.sub)));
  await sweep(s);
  const sent = await transfers(o.sub);
  assert.equal(sent.filter((t) => t.status !== "FAILED").reduce((n, t) => n + t.amountCents, 0), total);
  assert.equal(new Set((await s.gw.listTransfers({ transferGroup: (await order(o.orderId)).transferGroup })).data.map((t) => t.id)).size, 1);
  assert.equal(await owed(o.sub), 0);
  await checkLedger(assert, o.orderId);
});

test("payouts run weekly, a missed Monday is caught up, and Run now doesn't wait", { skip }, async () => {
  const s = stripe();
  await sweep(s); // whatever other tests left
  const o = await sold(s, {});
  // 2027-03-01 is a Monday.
  await setLast(new Date("2027-03-01T13:00:00Z"));
  const now = new Date("2027-03-03T13:00:00Z");
  assert.equal((await sweep(s, { force: false, now })).payoutsRan, false);
  assert.equal((await transfers(o.sub)).length, 0);
  // The run on Monday the 8th never happened. Tuesday's makes up for it.
  const tuesday = await sweep(s, { force: false, now: new Date("2027-03-09T13:00:00Z") });
  assert.equal(tuesday.payoutsRan, true);
  assert.equal((await transfers(o.sub)).length, 1);
  assert.equal((await db.setting.findUnique({ where: { key: KEY } })).value, "2027-03-09T13:00:00.000Z");
  assert.equal((await sweep(s, { force: false, now: new Date("2027-03-10T13:00:00Z") })).payoutsRan, false);
  const p = await sold(s, {});
  assert.equal((await sweep(s, { force: true, now: new Date("2027-03-10T14:00:00Z") })).payoutsRan, true);
  assert.equal((await transfers(p.sub)).length, 1);
  await setLast(null);
});

test("with nothing due the sweep never asks for Stripe", { skip }, async () => {
  await setLast(null);
  let asked = 0;
  const r = await payout.runPayoutSweep({ now: new Date("2020-01-06T13:00:00Z"), loadGateway: async () => { asked += 1; throw new Error("no Stripe here"); } });
  assert.equal(asked, 0);
  assert.equal(r.payoutsRan, true);
  await setLast(null);
});

test("an order from the other Stripe mode is refused, and the sweep leaves it alone", { skip }, async () => {
  const s = stripe();
  const o = await sold(s);
  const live = { ...s.gw, kind: "live" };
  await assert.rejects(pay({ gw: live }, o.sub), (e) => e.code === "wrong_stripe_mode");
  const r = await sweep({ gw: live });
  assert.ok(r.skipped.wrong_stripe_mode >= 1);
  assert.equal(s.made("createTransfer").length, 0);
  assert.equal((await transfers(o.sub)).length, 0);
});

test("Run now, retry and holds are for Super Admins only, and work with the marketplace off", { skip }, async () => {
  const s = stripe();
  site.gw = s.gw;
  const o = await sold(s);
  // The page and a run take the 100 that waited longest. Orders other tests left behind can't push this one out.
  await db.marketSubOrder.update({ where: { id: o.sub }, data: { payoutEligibleAt: new Date("2000-01-01") } });
  for (const as of [null, await user(), plainAdmin]) {
    assert.equal((await api("admin/market/payouts/run", { as })).code, 403);
    assert.equal((await api("admin/market/holds", { as, body: { action: "place", subOrderId: o.sub, note: "Not allowed" } })).code, 403);
  }
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: o.sub } }), 0);
  assert.equal((await transfers(o.sub)).length, 0);
  assert.equal((await api("admin/market/holds", { as: superAdmin, body: { action: "place", subOrderId: o.sub, note: "no" } })).code, 400);
  assert.equal((await api("admin/market/holds", { as: superAdmin, body: { action: "place", subOrderId: o.sub, note: "Checking this" } })).code, 200);
  assert.equal((await api("admin/market/payouts/run", { as: superAdmin, body: { subOrderId: o.sub } })).body.part.reason, "held");
  const h = await db.marketPayoutHold.findFirstOrThrow({ where: { subOrderId: o.sub } });
  assert.equal((await api("admin/market/holds", { as: superAdmin, body: { action: "release", holdId: h.id, note: "Checked it" } })).code, 200);
  const list = await api("admin/market/payouts/index", { as: plainAdmin, method: "GET" });
  assert.equal(list.code, 200);
  assert.ok(list.body.due.some((d) => d.id === o.sub && d.wait === null));
  const run = await api("admin/market/payouts/run", { as: superAdmin });
  assert.equal(run.code, 200);
  assert.ok(run.body.sweep.paid >= 1);
  assert.equal(await owed(o.sub), 0);
  assert.ok((await audits("all", "market.payout.run_requested")).length >= 1);
  assert.equal(await account(o.orderId, "SELLER_PAYABLE"), 0);
  site.gw = null;
});
