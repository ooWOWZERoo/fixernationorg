// Comparing the ledger with Stripe (SP-M3d-2), against a real, throwaway Postgres and a Stripe that
// says it's the live kind. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect, start } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { api, base, buyer, checkLedger, db, deliver, event, fees, finalize, giveBack, live, liveShop, order, parkLive, pay, plainAdmin, prepare, quiet, rnd, sim, site, skip, sold, stripe, superAdmin, timeout, toLive, toSim, WRITES } from "./_market-money.mjs";

let reconcile, daily, ledger;
before(async () => {
  await prepare();
  if (skip) return;
  reconcile = loadServer("src/lib/market/reconcile.ts", base);
  daily = loadServer("src/lib/market/reconcile-daily.ts", base);
  ledger = loadServer("src/lib/market/ledger.ts", base);
});
after(async () => {
  await parkLive();
  await disconnect();
});

/** A delivered order for 60.00. Stripe dates the charge `early` ms before we record it. */
async function sale(s, { isTest = false, early = 0, feePending = false } = {}) {
  const sh = await liveShop(isTest);
  const { orderId } = await start(buyer, [[await sh.listing(), 1]], s.gw, { expectedTotalCents: 6000 });
  const o = await order(orderId);
  assert.equal(o.simulated, false);
  const sessionId = o.payments[0].stripeCheckoutSessionId;
  const p = toLive(await sim.paySimulatedSession(s.store, { sessionId: toSim(sessionId), transferGroup: o.transferGroup, feePending }));
  s.txn({ type: "charge", sourceId: p.chargeId, amountCents: 6000, feeCents: 204, netCents: 5796, transferGroup: o.transferGroup, paymentIntentId: p.paymentIntentId, at: Date.now() - early });
  await quiet(() => finalize(s.gw, sessionId));
  const done = await order(orderId);
  await deliver(done.subOrders[0].id);
  return { orderId, sub: done.subOrders[0].id, seller: sh.seller, payment: done.payments[0], group: o.transferGroup, ...p };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** A moment on a whole second, with nothing of ours in the second before it. */
async function mark() {
  await wait(1100);
  const t = new Date(Math.ceil(Date.now() / 1000) * 1000);
  await wait(t.getTime() - Date.now() + 5);
  return t;
}
const run = (s, from, to, more = {}) => reconcile.reconcileLedger({ from, to, ...more }, s.gw);
const clean = (r) => assert.deepEqual([r.variances, r.totalVarianceCents, r.unbalanced, r.unchecked, r.incomplete], [[], 0, [], 0, false]);
const journal = (entries, over = {}) => ledger.postJournal({ journalId: "test:" + rnd(), simulated: false, entries, ...over }, { actor: "system" });
const cash = (cents, stripeRef) => [{ account: "PLATFORM_CASH", amountCents: cents, type: "ADJUSTMENT", stripeRef }, { account: "PLATFORM_REVENUE", amountCents: -cents, type: "ADJUSTMENT" }];

test("a bank dispute Stripe took money for and we never recorded is a variance, until it's synced (C4)", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  const dp = "dp_tst_" + rnd();
  s.txn({ type: "adjustment", sourceId: dp, chargeId: o.chargeId, amountCents: -6000, feeCents: 1500, netCents: -7500 });
  const t1 = await mark();
  const before = await run(s, t0, t1);
  assert.deepEqual(before.variances.map((v) => v.stripeRef), [dp]);
  assert.equal(before.totalVarianceCents, 7500);
  const chargebacks = loadServer("src/lib/market/chargebacks.ts", base);
  const gw = { ...s.gw, retrieveDispute: async () => ({ id: dp, chargeId: o.chargeId, paymentIntentId: o.paymentIntentId, amountCents: 6000, reason: "general", status: "needs_response", isChargeRefundable: false, evidenceDueAt: null, submissionCount: 0 }), retrieveBalanceTransactionsForDispute: async () => s.extra.filter((t) => t.sourceId === dp) };
  await quiet(() => chargebacks.syncChargeback(gw, dp));
  clean(await run(s, t0, await mark()));
});

test("a payment and its refund on different days both match", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  // Stripe has the charge just before our day starts, and we record it just after.
  const o = await sale(s, { early: 60_000 });
  await pay(s, o.sub);
  const t1 = await mark();
  const first = await run(s, t0, t1);
  clean(first);
  assert.equal(first.matched, 2); // the charge and the transfer
  assert.ok(s.asked.includes(o.chargeId), "the charge was looked up, because it's not in Stripe's list for the day");

  await giveBack(s, o);
  const t2 = await mark();
  const second = await run(s, t1, t2);
  clean(second);
  assert.equal(second.matched, 2); // the refund and the reversal
  clean(await run(s, t0, t2));
  await checkLedger(assert, o.orderId);
});

test("a reversal or refund made in the Stripe Dashboard is missing from the ledger, not other activity", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  await pay(s, o.sub);
  const sent = await db.marketTransfer.findFirstOrThrow({ where: { subOrderId: o.sub } });
  s.txn({ type: "transfer_refund", sourceId: "trr_tst_dash", netCents: 1000, transferId: sent.stripeTransferId });
  s.txn({ type: "refund", sourceId: "re_tst_dash", netCents: -700, paymentIntentId: o.paymentIntentId });
  s.txn({ type: "transfer_refund", sourceId: "trr_tst_unknown", netCents: 300 }); // we don't know this transfer, but only we make them
  s.txn({ type: "charge", sourceId: "ch_tst_membership", netCents: 1900 });
  const r = await run(s, t0, await mark());
  assert.deepEqual(r.variances.map((v) => [v.stripeRef, v.status, v.stripeCents, v.varianceCents, v.orderId]), [
    ["trr_tst_dash", "missing_in_ledger", 1000, -1000, o.orderId],
    ["re_tst_dash", "missing_in_ledger", -700, 700, o.orderId],
    ["trr_tst_unknown", "missing_in_ledger", 300, -300, null],
  ]);
  assert.deepEqual([r.totalVarianceCents, r.otherStripe], [2000, { count: 1, netCents: 1900 }]);
});

test("a ledger entry Stripe doesn't have, and one it has for another amount", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const [gone, off] = ["ch_tst_" + rnd(), "ch_tst_" + rnd()];
  const a = await journal(cash(900, gone));
  await journal(cash(500, off));
  s.txn({ type: "charge", sourceId: off, netCents: 450 });
  const listed = s.gw.listBalanceTransactions;
  // Stripe answers this way for an id it doesn't know.
  s.gw.listBalanceTransactions = async (i) => { if (i.sourceId === gone) throw Object.assign(new Error("No such source"), { code: "resource_missing" }); return listed(i); };
  const t1 = await mark();
  const r = await run(s, t0, t1);
  assert.deepEqual(r.variances.map((v) => [v.stripeRef, v.status, v.varianceCents]), [[gone, "missing_in_stripe", 900], [off, "amount_differs", 50]]);
  assert.deepEqual([r.variances[0].journalIds, r.totalVarianceCents], [[a.journalId], 950]);
  // An outage isn't a missing payment.
  s.gw.listBalanceTransactions = async (i) => { if (i.sourceId) throw timeout(); return listed(i); };
  await assert.rejects(run(s, t0, t1), /socket hang up/);
});

test("too many to look up: the report says it isn't complete and doesn't guess", { skip }, async () => {
  assert.equal(reconcile.MAX_LOOKUPS, 200);
  const s = live();
  const t0 = await mark();
  for (const cents of [900, 800, 700]) await journal(cash(cents, "ch_tst_" + rnd()));
  const t1 = await mark();
  const r = await run(s, t0, t1, { maxLookups: 1 });
  assert.deepEqual([r.incomplete, r.unchecked, r.variances.length, s.asked.length], [true, 2, 1, 1]);
  const late = await run(s, t0, t1, { stopAt: Date.now() - 1 });
  assert.deepEqual([late.incomplete, late.unchecked, late.variances.length], [true, 3, 0]);
  assert.deepEqual([(await run(s, t0, t1)).incomplete, (await run(s, t0, t1)).variances.length], [false, 3]);
});

test("simulated entries are left out and counted", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  const pretend = await sold(stripe());
  const r = await run(s, t0, await mark());
  clean(r);
  const count = await db.marketLedgerEntry.count({ where: { orderId: pretend.orderId } });
  assert.ok(count > 0);
  assert.deepEqual([r.matched, r.simulatedSkipped], [1, count]);
  assert.ok(o.orderId);
});

test("test sellers have figures of their own", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const real = await sale(s);
  const pretend = await sale(s, { isTest: true });
  s.txn({ type: "refund", sourceId: "re_tst_a", netCents: -700, paymentIntentId: pretend.paymentIntentId });
  s.txn({ type: "refund", sourceId: "re_tst_b", netCents: -200, paymentIntentId: real.paymentIntentId });
  const r = await run(s, t0, await mark());
  const flat = (x) => [x.matched, x.variances.map((v) => v.stripeRef), x.totalVarianceCents];
  assert.deepEqual([flat(r), flat(r.test)], [[1, ["re_tst_b"], 200], [1, ["re_tst_a"], 700]]);
});

test("a reversal nobody heard back about, for a refund that then failed", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  await pay(s, o.sub);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "after") throw timeout(); };
  const r = await giveBack(s, o);
  s.fault = null;
  const { stripeRefundId, amountCents } = await db.marketRefund.findUniqueOrThrow({ where: { id: r.refundId } });
  const listing = async () => (await run(s, t0, await mark())).unconfirmed.filter((u) => u.orderId === o.orderId);
  assert.deepEqual(await listing(), [], "it's still being worked on while the refund stands");
  // A stopped Stripe can't say what happened, so it stays open.
  const reads = s.gw.listTransferReversals;
  s.gw.listTransferReversals = async () => { throw timeout(); };
  await event(s, "refund.failed", { id: stripeRefundId, charge: o.chargeId, payment_intent: o.paymentIntentId, amount: amountCents, metadata: { marketRefundId: r.refundId } });
  s.gw.listTransferReversals = reads;
  const [found, ...more] = await listing();
  const row = await db.marketTransferReversal.findFirstOrThrow({ where: { refundId: r.refundId }, include: { transfer: true } });
  assert.equal(more.length, 0);
  assert.deepEqual([found.reversalId, found.refundId, found.amountCents, found.stripeTransferId], [row.id, r.refundId, row.amountCents, row.transfer.stripeTransferId]);
  await db.marketTransferReversal.update({ where: { id: row.id }, data: { status: "FAILED" } });
});

test("a won dispute whose reversal Stripe never answered about is listed, and an open or lost one isn't", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  await pay(s, o.sub);
  const transfer = await db.marketTransfer.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const id = "mcb_" + rnd();
  await db.marketChargeback.create({ data: { id, stripeDisputeId: "dp_tst_" + rnd(), stripeChargeId: o.chargeId, orderId: o.orderId, amountCents: 6000, reason: "general", stripeStatus: "needs_response", isInquiry: false, refundable: false, policySnapshot: {}, syncedAt: new Date() } });
  const r = await db.marketTransferReversal.create({ data: { id: "mtv_" + rnd(), transferId: transfer.id, chargebackId: id, amountCents: 1000 } });
  const t1 = await mark();
  const listing = async (stripeStatus) => {
    await db.marketChargeback.update({ where: { id }, data: { stripeStatus } });
    return (await run(s, t0, t1)).unconfirmed.filter((u) => u.orderId === o.orderId).map((u) => [u.reversalId, u.refundId, u.amountCents, u.stripeTransferId]);
  };
  for (const status of ["needs_response", "lost"]) assert.deepEqual(await listing(status), [], status);
  for (const status of ["won", "warning_closed"]) assert.deepEqual(await listing(status), [[r.id, null, 1000, transfer.stripeTransferId]], status);
  await db.marketTransferReversal.update({ where: { id: r.id }, data: { status: "FAILED" } });
});

test("comparing changes nothing, here or at Stripe", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  const o = await sale(s);
  await journal(cash(900, "ch_tst_" + rnd()));
  const t1 = await mark();
  for (const name of WRITES) s.gw[name] = async () => assert.fail(name + " was called");
  const state = async () => JSON.stringify([
    await db.marketLedgerEntry.findMany({ orderBy: { id: "asc" } }), await db.auditLog.count(), await db.notification.count(),
    await db.marketOrder.findUnique({ where: { id: o.orderId }, include: { payments: true, refunds: true, subOrders: { include: { transfers: true, holds: true } } } }),
  ]);
  const before = await state();
  assert.equal((await run(s, t0, t1)).variances.length, 1);
  assert.equal(await state(), before);
});

test("real money in a Stripe account needs its Stripe id, and everything that posts gives it", { skip }, async () => {
  const count = () => db.marketLedgerEntry.count();
  const before = await count();
  for (const account of ["PLATFORM_CASH", "PAYOUT_CLEARING", "REFUND_CLEARING"]) for (const stripeRef of [undefined, null, " "]) {
    const entries = [{ account, amountCents: 5, type: "ADJUSTMENT", stripeRef }, { account: "PLATFORM_REVENUE", amountCents: -5, type: "ADJUSTMENT" }];
    await assert.rejects(journal(entries), { code: "stripe_ref_missing" });
  }
  assert.equal(await count(), before);
  await journal(cash(5, null), { simulated: true });

  // Payment, late card fee, payout, refund with a reversal, refund with the fee waived, and a debt taken from a payout.
  const s = live();
  const t0 = await mark();
  const o = await sale(s, { feePending: true });
  await sim.reportSimulatedFee(s.store, toSim(o.paymentIntentId));
  assert.equal(await fees.settleProcessingFee(s.gw, o.payment.id), "settled");
  await pay(s, o.sub);
  await giveBack(s, o, { waive: true });
  const p = await sale(s);
  await giveBack(s, p);
  const types = await db.marketLedgerEntry.findMany({ where: { orderId: { in: [o.orderId, p.orderId] }, simulated: false }, distinct: ["account"], select: { account: true } });
  for (const a of ["PLATFORM_CASH", "PAYOUT_CLEARING", "REFUND_CLEARING", "SELLER_PAYABLE"]) assert.ok(types.some((t) => t.account === a), a + " was never posted to");
  await checkLedger(assert, o.orderId, p.orderId);
  clean(await run(s, t0, await mark()));
});

test("the admin run: Super Admin only, and it's on record", { skip }, async () => {
  const s = live();
  const t0 = await mark();
  await sale(s);
  const body = { from: t0.toISOString(), to: (await mark()).toISOString() };
  site.gw = s.gw;
  try {
    const go = (as) => api("admin/market/ledger/reconcile", { as, body });
    assert.equal((await go(plainAdmin)).code, 403);
    const r = await go(superAdmin);
    assert.deepEqual([r.code, r.body.report.matched, r.body.report.variances], [200, 1, []]);
    const saved = () => db.marketReconcileRun.findMany({ where: { from: new Date(body.from), to: new Date(body.to) }, orderBy: { seq: "asc" } });
    const [row, ...more] = await saved();
    assert.equal(more.length, 0);
    // Part of a day is never saved as that day's check.
    assert.deepEqual([row.ranBy, row.matched, row.incomplete, row.failed, row.automatic, row.day, row.environment], [superAdmin.id, 1, false, false, false, null, "local"]);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "market.reconcile.run", resourceId: row.id } });
    assert.deepEqual([audit.actorId, audit.metadata.matched], [superAdmin.id, 1]);
    // A comparison that breaks off is kept too, as failed.
    site.gw = { ...s.gw, listBalanceTransactions: async () => { throw timeout(); } };
    assert.notEqual((await quiet(() => go(superAdmin))).code, 200);
    assert.deepEqual((await saved()).map((r) => [r.failed, r.incomplete, r.report === null]), [[false, false, false], [true, true, true]]);
  } finally { site.gw = null; }
});

test("the daily check: tells admins once, and a Stripe that's down doesn't stop anything", { skip }, async () => {
  await sale(live()); // so there's a real payment somewhere
  // A day far from now, so nothing else is in it.
  const dayMs = Date.UTC(2100, 0, 1) + Math.floor(Math.random() * 300_000) * 86_400_000;
  const now = new Date(dayMs + 86_400_000 + 5_000);
  const day = new Date(dayMs).toISOString().slice(0, 10);
  const s = live();
  const check = (more = {}) => quiet(() => daily.reconcileYesterday({ now, budgetMs: 5_000, loadGateway: async () => s.gw, ...more }));
  const runs = () => db.marketReconcileRun.findMany({ where: { day }, orderBy: { seq: "asc" } });
  const told = () => db.notification.count({ where: { userId: superAdmin.id, link: "/admin/market/ledger?tab=reconcile&from=" + day + "&to=" + day } });

  assert.deepEqual(await check(), { state: "matched", problems: 0 });
  assert.deepEqual(await check({ loadGateway: async () => { throw timeout(); } }), { state: "incomplete", problems: 0 });
  assert.deepEqual(await check({ budgetMs: 50, loadGateway: () => new Promise(() => {}) }), { state: "incomplete", problems: 0 });
  assert.equal(await told(), 0);

  const ref = "ch_tst_" + rnd();
  const shared = { journalId: "test:" + rnd(), type: "ADJUSTMENT", simulated: false, createdAt: new Date(dayMs + 3_600_000) };
  await db.marketLedgerEntry.createMany({ data: [
    { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_CASH", amountCents: 900, stripeRef: ref },
    { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_REVENUE", amountCents: -900 },
  ] });
  for (let i = 0; i < 2; i++) assert.deepEqual(await check(), { state: "differences", problems: 1 });
  assert.equal(await told(), 1);
  const saved = await runs();
  assert.deepEqual(saved.map((r) => [r.automatic, r.incomplete, r.failed, r.alerted]), [
    [true, false, false, false], [true, true, true, false], [true, true, true, false], [true, false, false, true], [true, false, false, false],
  ]);
  assert.equal(await db.marketLedgerEntry.count({ where: { stripeRef: ref } }), 1);
});

test("a refund of a charge we never recorded is traced through the charge", { skip }, async () => {
  const s = live();
  const sh = await liveShop();
  const { orderId } = await start(buyer, [[await sh.listing(), 1]], s.gw, { expectedTotalCents: 6000 });
  const { transferGroup } = await order(orderId);
  const [ours, other] = ["ch_tst_" + rnd(), "ch_tst_" + rnd()];
  const asked = [];
  let down = false;
  s.gw.retrieveCharge = async (id) => { asked.push(id); if (down) throw timeout(); return { id, paymentIntentId: null, transferGroup: id === ours ? transferGroup : null }; };
  const t0 = await mark();
  s.txn({ type: "refund", sourceId: "re_tst_unrecorded", netCents: -6000, paymentIntentId: "pi_tst_" + rnd(), chargeId: ours });
  s.txn({ type: "refund", sourceId: "re_tst_book", netCents: -1900, paymentIntentId: "pi_tst_" + rnd(), chargeId: other });
  const t1 = await mark();
  const flat = (x) => [x.variances.map((v) => [v.stripeRef, v.varianceCents, v.orderId]), x.otherStripe, x.incomplete];
  assert.deepEqual(flat(await run(s, t0, t1)), [[["re_tst_unrecorded", 6000, orderId]], { count: 1, netCents: -1900 }, false]);
  assert.deepEqual(asked.sort(), [ours, other].sort());
  // Without an answer it stays with the rest, and the report says it isn't complete.
  down = true;
  assert.deepEqual(flat(await quiet(() => run(s, t0, t1))), [[], { count: 2, netCents: -7900 }, true]);
  down = false;
  assert.equal((await run(s, t0, t1, { maxLookups: 1 })).incomplete, true);
  // A charge we know, or one in the same list, isn't asked about.
  asked.length = 0;
  const o = await sale(s);
  s.txn({ type: "refund", sourceId: "re_tst_known", netCents: -100, chargeId: o.chargeId });
  s.txn({ type: "charge", sourceId: "ch_tst_listed", netCents: 5796, transferGroup });
  s.txn({ type: "refund", sourceId: "re_tst_listed", netCents: -200, chargeId: "ch_tst_listed" });
  const late = await run(s, t1, await mark());
  assert.deepEqual(late.variances.map((v) => [v.stripeRef, v.orderId]), [["ch_tst_listed", orderId], ["re_tst_listed", orderId], ["re_tst_known", o.orderId]]);
  assert.deepEqual(asked, []);
});

// ---- The daily check, on days far from now so nothing else is in them ----

const iso = (ms) => new Date(ms).toISOString();
const dayOf = (ms) => iso(ms).slice(0, 10);
const farDay = () => Date.UTC(2100, 0, 1) + Math.floor(Math.random() * 300_000) * 86_400_000;
const checkAt = (dayMs, loadGateway) => quiet(() => daily.reconcileYesterday({ now: new Date(dayMs + 86_400_000 + 5_000), budgetMs: 20_000, loadGateway }));
const runsOf = (dayMs) => db.marketReconcileRun.findMany({ where: { day: dayOf(dayMs) }, orderBy: { seq: "asc" } });
const alertsOf = (dayMs) => db.notification.findMany({ where: { userId: superAdmin.id, link: "/admin/market/ledger?tab=reconcile&from=" + dayOf(dayMs) + "&to=" + dayOf(dayMs) }, orderBy: { createdAt: "asc" } });
/** A ledger entry that day which Stripe doesn't have. */
async function problem(dayMs) {
  const shared = { journalId: "test:" + rnd(), type: "ADJUSTMENT", simulated: false, createdAt: new Date(dayMs + 3_600_000) };
  await db.marketLedgerEntry.createMany({ data: [
    { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_CASH", amountCents: 900, stripeRef: "ch_tst_" + rnd() },
    { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_REVENUE", amountCents: -900 },
  ] });
}
const DAY = 86_400_000;

test("a day that failed is reported once and checked again later, with its differences", { skip }, async () => {
  await sale(live());
  const s = live();
  const up = async () => s.gw;
  const down = async () => { throw timeout(); };
  const d = farDay();
  assert.deepEqual(await checkAt(d, up), { state: "matched", problems: 0 });
  await problem(d + DAY);
  for (let i = 0; i < 2; i++) assert.deepEqual(await checkAt(d + DAY, down), { state: "incomplete", problems: 0 });
  assert.deepEqual((await alertsOf(d + DAY)).map((n) => n.title), ["The marketplace ledger check didn't finish"]);
  assert.equal(await db.notification.count({ where: { userId: plainAdmin.id, body: { contains: dayOf(d + DAY) } } }), 1);
  // Two days later. The day in between was never tried at all.
  await problem(d + 2 * DAY);
  assert.deepEqual(await checkAt(d + 3 * DAY, up), { state: "differences", problems: 2 });
  assert.deepEqual((await alertsOf(d + DAY)).map((n) => n.title), ["The marketplace ledger check didn't finish", "The marketplace ledger doesn't match Stripe"]);
  assert.equal((await alertsOf(d + 2 * DAY)).length, 1);
  assert.deepEqual([(await runsOf(d)).length, (await runsOf(d + DAY)).length, (await runsOf(d + 2 * DAY)).length], [1, 3, 1]);
  // Nothing is left to catch up on, and it never went further back than 31 days.
  assert.deepEqual(await checkAt(d + 3 * DAY, up), { state: "matched", problems: 0 });
  assert.deepEqual([(await runsOf(d + DAY)).length, (await runsOf(d - 30 * DAY)).length, (await runsOf(d - 31 * DAY)).length], [3, 1, 0]);
});

test("a day that was only partly checked is reported and tried again, even after a later day was fine", { skip }, async () => {
  const s = live();
  const d = farDay();
  const cut = { ...s.gw, listBalanceTransactions: async () => ({ data: [{ id: "txn_tst_" + rnd(), type: "refund", amountCents: -5, feeCents: 0, netCents: -5, sourceId: "re_tst_" + rnd(), transferGroup: null, paymentIntentId: null, transferId: null, chargeId: "ch_tst_x" }], hasMore: false }), retrieveCharge: async () => { throw timeout(); } };
  // Every day in the window is cut short: one message for each.
  assert.equal((await checkAt(d, async () => cut)).state, "incomplete");
  assert.deepEqual([(await alertsOf(d)).length, (await alertsOf(d - 5 * DAY)).length], [1, 1]);
  assert.equal((await checkAt(d, async () => cut)).state, "incomplete");
  assert.deepEqual([(await alertsOf(d)).length, (await runsOf(d)).length], [1, 2]);
  assert.equal((await checkAt(d + DAY, async () => s.gw)).state, "matched");
  assert.equal((await runsOf(d)).at(-1).incomplete, false);
  assert.equal((await alertsOf(d)).length, 1);
});

test("daily checks running at the same time send one message", { skip }, async () => {
  const s = live();
  for (let i = 0; i < 5; i++) {
    const d = farDay();
    await problem(d);
    // They all have their report before the first one saves it.
    let waiting = 0, open;
    const gate = new Promise((done) => (open = done));
    const gw = { ...s.gw, listTransfers: async (q) => { if (q.createdFrom === d / 1000) { if (++waiting === 4) open(); await gate; } return s.gw.listTransfers(q); } };
    await Promise.all(Array.from({ length: 4 }, () => checkAt(d, async () => gw)));
    assert.equal((await alertsOf(d)).length, 1);
  }
});

test("more problems on a rerun is news, the same ones aren't", { skip }, async () => {
  const s = live();
  const d = farDay();
  const count = async () => (await alertsOf(d)).length;
  await problem(d);
  const seen = [];
  for (const add of [false, false, true, false]) {
    if (add) await problem(d);
    await checkAt(d, async () => s.gw);
    seen.push(await count());
  }
  assert.deepEqual(seen, [1, 1, 2, 2]);
  assert.match((await alertsOf(d)).at(-1).body, /found 2 problems/);
});

test("the ledger page lists days that are still open, whatever the last run said", { skip }, async () => {
  const today = Date.parse(dayOf(Date.now()));
  const oldest = await db.marketPayment.findFirstOrThrow({ where: { simulated: false }, orderBy: { createdAt: "asc" } });
  await db.marketPayment.update({ where: { id: oldest.id }, data: { createdAt: new Date(today - 4 * DAY + 5_000) } });
  const made = [];
  const record = async (from, to, facts, ranAt = new Date()) => made.push((await db.marketReconcileRun.create({
    data: { environment: "local", from: new Date(from), to: new Date(to), day: to - from === DAY && to <= ranAt.getTime() ? dayOf(from) : null, automatic: false, failed: false, stripeSimulated: false, alerted: false, alertedIncomplete: false, ranBy: "test", ranAt, ...facts },
  })).id);
  const page = async () => (await api("admin/market/ledger/index", { as: plainAdmin, method: "GET" })).body;
  try {
    for (const n of [4, 2]) await record(today - n * DAY, today - (n - 1) * DAY, { automatic: true, incomplete: false });
    await record(today - 3 * DAY, today - 2 * DAY, { automatic: true, incomplete: true, failed: true });
    await record(today - 2 * DAY, today - DAY, { automatic: true, incomplete: false, matched: 5 });
    const p = await page();
    assert.deepEqual([p.lastRun.matched, p.openDays], [5, [dayOf(today - 3 * DAY)]]);
    // Yesterday joins the list only once it was tried and not finished.
    await record(today - DAY, today, { automatic: true, incomplete: true });
    assert.deepEqual((await page()).openDays, [dayOf(today - 3 * DAY), dayOf(today - DAY)]);
    // A run by an admin counts when the day was over by then.
    await record(today - 3 * DAY, today - 2 * DAY, { incomplete: false }, new Date(today - 3 * DAY + 3_600_000));
    assert.equal((await page()).openDays.length, 2);
    // A longer range closes no day, however clean. Each day needs its own.
    await record(today - 4 * DAY, today, { incomplete: false });
    assert.equal((await page()).openDays.length, 2);
    for (const n of [3, 1]) await record(today - n * DAY, today - (n - 1) * DAY, { incomplete: false });
    assert.deepEqual((await page()).openDays, []);
  } finally {
    await db.marketReconcileRun.deleteMany({ where: { id: { in: made } } });
    await db.marketPayment.update({ where: { id: oldest.id }, data: { createdAt: oldest.createdAt } });
  }
});
