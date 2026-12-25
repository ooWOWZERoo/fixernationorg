// Comparing the ledger with Stripe (SP-M3d-2), against a real, throwaway Postgres and a Stripe that
// says it's the live kind. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect, start } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { api, base, buyer, checkLedger, db, deliver, event, fees, finalize, giveBack, order, pay, plainAdmin, prepare, quiet, rnd, shop, sim, site, skip, sold, stripe, superAdmin, timeout } from "./_market-money.mjs";

let reconcile, daily, ledger;
before(async () => {
  await prepare();
  if (skip) return;
  reconcile = loadServer("src/lib/market/reconcile.ts", base);
  daily = loadServer("src/lib/market/reconcile-daily.ts", base);
  ledger = loadServer("src/lib/market/ledger.ts", base);
});
after(async () => {
  // Payout sweeps in the other test files must not find these orders.
  await db?.marketSubOrder.updateMany({ where: { order: { simulated: false } }, data: { payoutEligibleAt: new Date(Date.UTC(2200, 0, 1)) } });
  await disconnect();
});

const swap = (v, from, to) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replaceAll(from, to)));
const toSim = (v) => swap(v, "_tst_", "_sim_");
const toLive = (v) => swap(v, "_sim_", "_tst_");
const WRITES = ["createConnectAccount", "createAccountLink", "createTransfer", "createTransferReversal", "createRefund", "createCheckoutSession", "expireCheckoutSession"];

/** The simulated Stripe with real-looking ids, dates on its balance transactions, and charges among them. */
function live() {
  const s = stripe();
  const inner = s.gw;
  const dates = new Map();
  s.extra = [];
  s.asked = [];
  const simulated = async () => toLive((await inner.listBalanceTransactions({ limit: 100_000 })).data);
  const gw = { kind: "live" };
  for (const [name, fn] of Object.entries(inner)) {
    if (typeof fn !== "function") continue;
    gw[name] = async (input) => {
      try { return toLive(await fn(toSim(input))); }
      finally { if (WRITES.includes(name)) for (const t of await simulated()) if (!dates.has(t.id)) dates.set(t.id, Date.now()); }
    };
  }
  gw.listBalanceTransactions = async ({ sourceId, createdFrom = 0, createdTo = Infinity, startingAfter, limit = 10 } = {}) => {
    if (sourceId) s.asked.push(sourceId);
    const all = [...(await simulated()).map((t) => ({ ...t, at: dates.get(t.id) })), ...s.extra]
      .filter((t) => (sourceId ? t.sourceId === sourceId : t.at / 1000 >= createdFrom && t.at / 1000 < createdTo)).sort((a, b) => (a.id < b.id ? -1 : 1));
    const rest = startingAfter ? all.filter((t) => t.id > startingAfter) : all;
    return { data: rest.slice(0, limit), hasMore: rest.length > limit };
  };
  const { listTransfers } = gw;
  gw.listTransfers = async ({ createdFrom = 0, createdTo = Infinity, ...input } = {}) => {
    const sentAt = new Map((await simulated()).filter((t) => t.type === "transfer").map((t) => [t.sourceId, dates.get(t.id) / 1000]));
    const page = await listTransfers(input);
    return { ...page, data: page.data.filter((t) => sentAt.get(t.id) >= createdFrom && sentAt.get(t.id) < createdTo) };
  };
  s.gw = gw;
  s.txn = (t) => s.extra.push({ id: "txn_tst_" + rnd(), at: Date.now(), feeCents: 0, amountCents: t.netCents, transferGroup: null, paymentIntentId: null, transferId: null, ...t });
  return s;
}

/** A shop that's set up with the real Stripe. */
async function liveShop(isTest = false) {
  const sh = await shop();
  await db.seller.update({ where: { id: sh.seller.id }, data: { stripeSimulated: false, isTest, stripeAccountId: toLive(sh.seller.stripeAccountId) } });
  return sh;
}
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
    const [row, ...more] = await db.auditLog.findMany({ where: { action: "market.ledger.reconciled", resourceId: body.from + "/" + body.to } });
    assert.equal(more.length, 0);
    assert.deepEqual([row.actorId, row.metadata.matched, row.metadata.incomplete], [superAdmin.id, 1, false]);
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
  const runs = () => db.auditLog.findMany({ where: { action: "market.ledger.reconciled", resourceId: new Date(dayMs).toISOString() + "/" + new Date(dayMs + 86_400_000).toISOString() }, orderBy: { createdAt: "asc" } });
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
  assert.deepEqual(saved.map((r) => [r.metadata.automatic, r.metadata.incomplete, r.metadata.failed ?? false, r.metadata.alerted ?? false]), [
    [true, false, false, false], [true, true, true, false], [true, true, true, false], [true, false, false, true], [true, false, false, false],
  ]);
  assert.equal(await db.marketLedgerEntry.count({ where: { stripeRef: ref } }), 1);
});
