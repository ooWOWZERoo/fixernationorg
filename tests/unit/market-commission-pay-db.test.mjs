// Paying a marketplace commission by hand (SP-M3d-2), against a real, throwaway Postgres.
// See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { api, base, checkLedger, code, db, giveBack, live, liveShop, parkLive, plainAdmin, prepare, quiet, refund, refunds, rnd, shop, skip, site, sold, stripe, superAdmin, timeout, user } from "./_market-money.mjs";

before(prepare);
after(async () => { await parkLive(); await disconnect(); });
const REF = "Check 1042";

/** A sale of one item for 50.00 that earned the affiliate 2.50. */
async function earned(s) {
  const o = await sold(s, { promoCode: await code(500, "0.05") });
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
  const row = await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: line.id } });
  return { ...o, line, row, affiliateId: row.affiliateId };
}
const payIt = (id, body = {}, as = superAdmin) => api("admin/commissions/[id]", { as, id, method: "PATCH", body: { action: "pay", reference: REF, ...body } });
const read = (id) => db.commissionLedger.findUniqueOrThrow({ where: { id } });
const entries = (lineId, where = {}) => db.marketLedgerEntry.findMany({ where: { lineId, ...where }, orderBy: { idempotencyKey: "asc" } });
const payable = async (lineId) => 0 - (await entries(lineId, { account: "COMMISSION_PAYABLE" })).reduce((n, e) => n + e.amountCents, 0);
const payouts = (lineId) => entries(lineId, { type: "COMMISSION_PAYOUT" });

/** What the four commission pages say about this affiliate, in cents. */
async function pages(affiliateId) {
  const cents = (n) => Math.round(n * 100);
  const props = async (file, params, user = superAdmin) => {
    site.session = user;
    return (await loadServer("src/pages/admin/" + file, base).getServerSideProps({ req: {}, res: {}, resolvedUrl: "/", params, query: {} })).props;
  };
  const queue = (await props("commissions/index.tsx")).groups.find((g) => g.affiliateId === affiliateId);
  const list = (await props("affiliates/index.tsx")).affiliates.find((a) => a.id === affiliateId);
  const detail = await props("affiliates/[id].tsx", { id: affiliateId });
  const { userId } = await db.affiliateAssignment.findUniqueOrThrow({ where: { id: affiliateId } });
  const own = (await api("account/commissions", { as: { id: userId, role: "AFFILIATE" }, method: "GET" })).body.totals;
  const owed = [cents(queue?.totalApproved ?? 0), cents(list.totalOwed), cents(detail.totalOwed), cents(own.approved)];
  const paid = [cents(list.totalPaid), cents(detail.totalPaid), cents(own.paid)];
  assert.equal(new Set(owed).size, 1, "owed differs between pages: " + owed);
  assert.equal(new Set(paid).size, 1, "paid differs between pages: " + paid);
  return { owed: owed[0], paid: paid[0] };
}

test("paying posts one balanced journal with the reference, and the audit entry goes with it", { skip }, async () => {
  const o = await earned(stripe());
  const r = await payIt(o.row.id, { payoutBatchId: "DEC-2026", notes: "Sent by post" });
  assert.deepEqual([r.code, r.body.status, r.body.payoutBatchId, r.body.notes], [200, "PAID", "DEC-2026", "Sent by post"]);
  assert.ok(r.body.paidAt);
  const posted = await payouts(o.line.id);
  assert.deepEqual(posted.map((e) => [e.journalId, e.account, e.amountCents, e.stripeRef, e.memo, e.affiliateId]), [
    ["line:" + o.line.id + ":commission:paid", "COMMISSION_PAYABLE", 250, null, REF, o.affiliateId],
    ["line:" + o.line.id + ":commission:paid", "EXTERNAL_PAYMENTS", -250, null, REF, o.affiliateId],
  ]);
  assert.equal(await payable(o.line.id), 0);
  await checkLedger(assert, o.orderId);
  const [audit, ...more] = await db.auditLog.findMany({ where: { resourceId: o.row.id, action: "market.commission.paid" } });
  assert.equal(more.length, 0);
  assert.deepEqual([audit.actorId, audit.metadata.paidCents, audit.metadata.reference, audit.metadata.external], [superAdmin.id, 250, REF, true]);
});

test("the four pages agree before paying, after it, and after a part and a full refund", { skip }, async () => {
  const s = live();
  const o = await earned(s);
  assert.deepEqual(await pages(o.affiliateId), { owed: 250, paid: 0 });
  assert.equal((await payIt(o.row.id)).code, 200);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 250 });
  // 40% of the 45.83 the buyer paid for the item. The rest of the discount went to the shipping.
  await giveBack(s, o, { lines: [{ lineId: o.line.id, cents: 1833 }] });
  assert.deepEqual([await pages(o.affiliateId), await payable(o.line.id)], [{ owed: -100, paid: 250 }, -100]);
  await giveBack(s, o);
  assert.deepEqual([await pages(o.affiliateId), await payable(o.line.id)], [{ owed: -250, paid: 250 }, -250]);
  assert.equal((await read(o.row.id)).status, "PAID");
  await checkLedger(assert, o.orderId);
});

test("a commission lowered by a refund is paid at the lower amount", { skip }, async () => {
  const s = live();
  const o = await earned(s);
  await giveBack(s, o, { lines: [{ lineId: o.line.id, cents: 1833 }] });
  assert.equal((await payIt(o.row.id, { notes: "Paid the rest" })).code, 200);
  assert.deepEqual((await payouts(o.line.id)).map((e) => e.amountCents), [150, -150]);
  assert.match((await read(o.row.id)).notes, /taken back after refund.*\nPaid the rest$/s);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 150 });
});

test("ten payments at once pay once, and sending it again changes nothing", { skip }, async () => {
  const o = await earned(stripe());
  const all = await Promise.all(Array.from({ length: 10 }, () => payIt(o.row.id)));
  assert.deepEqual(all.map((r) => r.code), Array(10).fill(200));
  assert.equal(new Set(all.map((r) => r.body.paidAt)).size, 1);
  const saved = await read(o.row.id);
  assert.equal((await payIt(o.row.id, { notes: "Again" })).code, 200);
  const other = await payIt(o.row.id, { reference: "Check 9999" });
  assert.deepEqual([other.code, other.body.code], [409, "already_paid"]);
  assert.deepEqual(await read(o.row.id), saved);
  assert.equal((await payouts(o.line.id)).length, 2);
  assert.equal(await db.auditLog.count({ where: { resourceId: o.row.id, action: "market.commission.paid" } }), 1);
});

for (const [name, refundCents] of [["full", 250], ["part", 100]]) {
  test("paying while a " + name + " refund takes it back: never lost, never taken twice", { skip }, async () => {
    const { payMarketCommission, reverseLineCommission } = loadServer("src/lib/market/commission.ts", base);
    const s = stripe();
    const seen = new Set();
    for (let i = 0; i < 25; i++) {
      const o = await earned(s);
      const inTx = (fn) => db.$transaction(fn, { timeout: 20_000, maxWait: 10_000 });
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      const jobs = [
        () => inTx((tx) => payMarketCommission(tx, o.row.id, { reference: REF }, { id: superAdmin.id })),
        () => inTx((tx) => reverseLineCommission(tx, { lineId: o.line.id, refundId: "mrf_" + "a1b2" + i, amountCents: refundCents })),
      ];
      // Every other round the refund goes first, some of them with a head start.
      const [pay, refund] = await Promise.allSettled([wait(i % 2 ? i % 5 : 0).then(jobs[0]), wait(i % 2 ? 0 : i % 5).then(jobs[1])]);
      assert.equal(refund.status, "fulfilled", String(refund.reason));
      assert.equal(refund.value, refundCents);
      const row = await read(o.row.id);
      const negative = await db.commissionLedger.findMany({ where: { sourceType: "REVERSAL", sourceRef: { startsWith: o.line.id + ":" } } });
      const paidCents = (await payouts(o.line.id)).find((e) => e.amountCents > 0)?.amountCents ?? 0;
      const back = (await entries(o.line.id, { type: "COMMISSION_REVERSAL", account: "COMMISSION_PAYABLE" })).map((e) => e.amountCents);
      assert.deepEqual(back, [refundCents]);
      assert.equal(await payable(o.line.id), 250 - refundCents - paidCents);
      if (pay.status === "rejected") {
        // The whole commission was gone first.
        assert.deepEqual([pay.reason.code, refundCents, row.status, paidCents, negative.length], ["not_approved", 250, "REVERSED", 0, 0]);
        seen.add("refund first");
      } else if (paidCents === 250) {
        assert.deepEqual([row.status, Number(row.commissionAmount), negative.map((n) => Number(n.commissionAmount) * 100)], ["PAID", 2.5, [-refundCents]]);
        seen.add("payment first");
      } else {
        assert.deepEqual([row.status, paidCents, Number(row.commissionAmount) * 100, negative.length], ["PAID", 250 - refundCents, paidCents, 0]);
        seen.add("refund first");
      }
      await checkLedger(assert, o.orderId);
    }
    assert.deepEqual([...seen].sort(), ["payment first", "refund first"], "both orders have to happen for this test to mean anything");
  });
}

/** An affiliate with 10.00 approved, and 2.50 to come off because a sale they were paid for was refunded. */
async function owedLessRefund() {
  const s = live();
  const promoCode = await code(500, "0.05");
  const sale = async (qty) => {
    const o = await sold(s, { promoCode, items: [[{}, qty]], who: await user() });
    const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
    return { ...o, line, row: await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: line.id } }) };
  };
  const old = await sale(1);
  assert.equal((await payIt(old.row.id)).code, 200);
  await giveBack(s, old);
  const fresh = await sale(4);
  const negative = await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "REVERSAL", sourceRef: { startsWith: old.line.id + ":" } } });
  assert.deepEqual([Number(fresh.row.commissionAmount), Number(negative.commissionAmount)], [10, -2.5]);
  return { s, old, fresh, negative, affiliateId: fresh.row.affiliateId };
}
const payAll = (affiliateId, expectedCents, body = {}, as = superAdmin) => api("admin/commissions/pay-all", { as, body: { affiliateId, expectedCents, reference: "Check 2000", ...body } });

test("pay all pays what's left after refunds, and the refund can't come off twice", { skip }, async () => {
  const o = await owedLessRefund();
  assert.deepEqual(await pages(o.affiliateId), { owed: 750, paid: 250 });
  const r = await payAll(o.affiliateId, 750, { payoutBatchId: "JAN-2027" });
  assert.deepEqual([r.code, r.body.paidCents, [...r.body.rowIds].sort()], [200, 750, [o.fresh.row.id, o.negative.id].sort()]);
  const after = [await read(o.fresh.row.id), await read(o.negative.id)];
  assert.deepEqual(after.map((x) => [x.status, x.payoutBatchId]), [["PAID", "JAN-2027"], ["PAID", "JAN-2027"]]);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 1000 });
  // Again: nothing to pay, nothing changes.
  const again = await payAll(o.affiliateId, 750);
  assert.deepEqual([again.code, again.body.code], [409, "nothing_to_pay"]);
  assert.deepEqual([await read(o.fresh.row.id), await read(o.negative.id)], after);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 1000 });
  // The ledger says 2.50 was sent the first time and 7.50 the second.
  const sent = await db.marketLedgerEntry.findMany({ where: { affiliateId: o.affiliateId, account: "EXTERNAL_PAYMENTS" } });
  const sum = (memo) => 0 - sent.filter((e) => e.memo === memo).reduce((n, e) => n + e.amountCents, 0);
  assert.deepEqual([sum(REF), sum("Check 2000")], [250, 750]);
  assert.deepEqual([await payable(o.old.line.id), await payable(o.fresh.line.id)], [0, 0]);
  await checkLedger(assert, o.old.orderId, o.fresh.orderId);
  // The next sale is paid in full.
  const book = await db.commissionLedger.create({ data: { affiliateId: o.affiliateId, sourceType: "PROMO_CODE", description: "Book", grossAmount: "40", commissionAmount: "4", status: "APPROVED" } });
  assert.deepEqual([(await payAll(o.affiliateId, 400)).body.paidCents, (await read(book.id)).status], [400, "PAID"]);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 1400 });
});

test("ten pay alls at once record one payment", { skip }, async () => {
  const o = await owedLessRefund();
  const all = await Promise.all(Array.from({ length: 10 }, () => payAll(o.affiliateId, 750)));
  assert.deepEqual(all.map((r) => r.code).sort(), [200, ...Array(9).fill(409)]);
  assert.deepEqual(await pages(o.affiliateId), { owed: 0, paid: 1000 });
  assert.equal((await payouts(o.fresh.line.id)).length, 2);
});

test("pay all records everything or nothing", { skip }, async () => {
  const o = await owedLessRefund();
  const book = await db.commissionLedger.create({ data: { affiliateId: o.affiliateId, sourceType: "PROMO_CODE", description: "Book", grossAmount: "40", commissionAmount: "4", status: "APPROVED" } });
  const ids = [o.fresh.row.id, o.negative.id, book.id];
  const refused = async (want, cents, body, as) => {
    const r = await payAll(o.affiliateId, cents, body, as);
    assert.deepEqual([r.code, r.body.code], want);
    for (const id of ids) assert.equal((await read(id)).status, "APPROVED");
  };
  await refused([409, "amount_changed"], 1400);
  await refused([400, "payment_reference_needed"], 1150, { reference: " " });
  await refused([403, "super_admin_only"], 400, {}, plainAdmin);
  assert.equal((await payAll(o.affiliateId, 1150, {}, { id: "x", role: "MEMBER", adminRole: "NONE" })).code, 403);
  const { userId } = await db.affiliateAssignment.findUniqueOrThrow({ where: { id: o.affiliateId } });
  await db.sellerMember.create({ data: { sellerId: o.fresh.seller.id, userId, role: "STAFF" } });
  await refused([409, "SELLER_MEMBER"], 1150);
  assert.equal(await db.auditLog.count({ where: { resourceId: o.fresh.row.id, action: "market.commission.blocked" } }), 1);
  assert.deepEqual([(await payouts(o.fresh.line.id)).length, await payable(o.old.line.id)], [0, -250]);
  // Only the refund is left: nothing to pay until they earn more.
  await db.commissionLedger.updateMany({ where: { id: { in: [o.fresh.row.id, book.id] } }, data: { status: "ON_HOLD" } });
  const r = await payAll(o.affiliateId, -250);
  assert.deepEqual([r.code, r.body.code, (await read(o.negative.id)).status], [409, "nothing_to_pay", "APPROVED"]);
});

test("without a refund to take off, any admin can pay all the other commissions", { skip }, async () => {
  const o = await earned(stripe());
  const book = await db.commissionLedger.create({ data: { affiliateId: o.affiliateId, sourceType: "PROMO_CODE", description: "Book", grossAmount: "40", commissionAmount: "4", status: "APPROVED" } });
  const r = await payAll(o.affiliateId, 400, { reference: undefined }, plainAdmin);
  assert.deepEqual([r.code, r.body.rowIds, (await read(o.row.id)).status], [200, [book.id], "APPROVED"]);
  assert.equal(await db.auditLog.count({ where: { resourceId: book.id, action: "commission.paid" } }), 1);
});

test("an affiliate who has since joined the seller can't be paid, and nothing changes", { skip }, async () => {
  const o = await earned(stripe());
  const { userId } = await db.affiliateAssignment.findUniqueOrThrow({ where: { id: o.affiliateId } });
  await db.sellerMember.create({ data: { sellerId: o.seller.id, userId, role: "STAFF" } });
  const r = await payIt(o.row.id);
  assert.deepEqual([r.code, r.body.code], [409, "SELLER_MEMBER"]);
  assert.deepEqual([(await read(o.row.id)).status, (await payouts(o.line.id)).length, await payable(o.line.id)], ["APPROVED", 0, 250]);
  const audit = await db.auditLog.findFirstOrThrow({ where: { resourceId: o.row.id, action: "market.commission.blocked" } });
  assert.deepEqual([audit.metadata.stage, audit.metadata.reason], ["payment", "SELLER_MEMBER"]);
});

test("who can pay, and what they have to say", { skip }, async () => {
  const o = await earned(stripe());
  const saved = await read(o.row.id);
  const refused = async (want, body, as) => { const r = await payIt(o.row.id, body, as); assert.deepEqual([r.code, r.body.code], want); };
  await refused([403, "super_admin_only"], {}, plainAdmin);
  assert.equal((await payIt(o.row.id, {}, { id: "x", role: "MEMBER", adminRole: "NONE" })).code, 403);
  for (const reference of [undefined, "", "   "]) await refused([400, "payment_reference_needed"], { reference });
  assert.equal((await payIt(o.row.id, { reference: "x".repeat(201) })).code, 400);
  for (const status of ["PENDING", "ON_HOLD"]) {
    await db.commissionLedger.update({ where: { id: o.row.id }, data: { status } });
    await refused([409, "not_approved"]);
  }
  await db.commissionLedger.update({ where: { id: o.row.id }, data: { status: "APPROVED", commissionAmount: "3.00" } });
  await refused([409, "commission_mismatch"]);
  await db.commissionLedger.update({ where: { id: o.row.id }, data: { commissionAmount: saved.commissionAmount } });
  for (const status of ["SUSPENDED", "ON_HOLD"]) {
    await db.affiliateAssignment.update({ where: { id: o.affiliateId }, data: { status } });
    await refused([409, "affiliate_not_active"]);
  }
  assert.equal((await payouts(o.line.id)).length, 0);
  // Other commissions work as before: any admin, no reference.
  const book = await db.commissionLedger.create({ data: { affiliateId: o.affiliateId, sourceType: "PROMO_CODE", description: "Book", grossAmount: "10", commissionAmount: "1", status: "APPROVED" } });
  assert.deepEqual([(await payIt(book.id, { reference: undefined }, plainAdmin)).code, (await read(book.id)).status], [200, "PAID"]);
});

test("commission payable adds up per affiliate, and keeps test and simulated sales apart", { skip }, async () => {
  const { loadCommissionPayable } = loadServer("src/lib/market/commission-views.ts", base);
  const s = stripe();
  const o = await earned(s);
  const t = await earned(s);
  await db.seller.update({ where: { id: t.seller.id }, data: { isTest: true } });
  const accrue = (x, cents) => db.marketLedgerEntry.createMany({ data: ["COMMISSION_PAYABLE", "PLATFORM_REVENUE"].map((account, i) => ({ journalId: "test:" + rnd(), idempotencyKey: "test:" + rnd(), account, amountCents: i ? cents : -cents, type: "COMMISSION_ACCRUAL", affiliateId: x.affiliateId, sellerId: x.seller.id, simulated: false })) });
  await accrue(o, 700);
  await accrue(t, 900);
  const all = await loadCommissionPayable();
  const of = (kind, x) => all[kind].rows.find((r) => r.affiliateId === x.affiliateId)?.cents;
  assert.deepEqual([of("real", o), of("test", o), of("simulated", o)], [700, undefined, 250]);
  assert.deepEqual([of("real", t), of("test", t), of("simulated", t)], [undefined, 900, 250]);
  assert.equal(all.real.totalCents, all.real.rows.reduce((n, r) => n + r.cents, 0));
  await payIt(o.row.id);
  assert.equal((await loadCommissionPayable()).simulated.rows.find((r) => r.affiliateId === o.affiliateId), undefined);
  assert.equal((await api("admin/market/ledger/commission", { as: plainAdmin, method: "GET" })).code, 200);
  assert.equal((await api("admin/market/ledger/commission", { as: { role: "MEMBER", adminRole: "NONE" }, method: "GET" })).code, 403);
});

const book = (affiliateId, amount = "4", status = "APPROVED") => db.commissionLedger.create({ data: { affiliateId, sourceType: "PROMO_CODE", description: "Book", grossAmount: "40", commissionAmount: amount, status } });
const affiliateOf = async (promoCode) => (await db.promoCode.findUniqueOrThrow({ where: { code: promoCode } })).affiliateId;
const inTx = (fn) => db.$transaction(fn, { timeout: 20_000, maxWait: 10_000 });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const approvedCents = async (affiliateId) => (await db.commissionLedger.findMany({ where: { affiliateId, status: "APPROVED" } })).reduce((n, r) => n + Math.round(Number(r.commissionAmount) * 100), 0);

test("pay all leaves out simulated and test sellers' sales and their refunds, and agrees with the ledger page", { skip }, async () => {
  const { loadCommissionPayable } = loadServer("src/lib/market/commission-views.ts", base);
  const promoCode = await code(500, "0.05");
  const affiliateId = await affiliateOf(promoCode);
  const sale = async (s, isTest = false) => {
    const o = await sold(s, { promoCode, shops: [await (s.live ? liveShop(isTest) : shop())], who: await user() });
    const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub } });
    return { ...o, row: await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: line.id } }) };
  };
  const [pretend, real] = [stripe(), live()];
  const open = [];
  // One of each still waiting, and one of each that was paid and then refunded.
  for (const [s, isTest] of [[pretend, false], [real, true]]) {
    open.push((await sale(s, isTest)).row.id);
    const old = await sale(s, isTest);
    assert.equal((await payIt(old.row.id)).code, 200);
    await giveBack(s, old);
    open.push((await db.commissionLedger.findFirstOrThrow({ where: { sourceType: "REVERSAL", sourceRef: { startsWith: old.row.sourceRef + ":" } } })).id);
  }
  // Alone, none of it can be paid.
  assert.deepEqual((await payAll(affiliateId, 0)).body.code, "nothing_to_pay");
  const a = await sale(real);
  const owed = async () => (await loadCommissionPayable()).real.rows.find((r) => r.affiliateId === affiliateId)?.cents ?? 0;
  assert.deepEqual([await owed(), (await pages(affiliateId)).owed], [250, 250]);

  site.session = superAdmin;
  const { props } = await loadServer("src/pages/admin/commissions/index.tsx", base).getServerSideProps({ req: {}, res: {}, resolvedUrl: "/", query: {} });
  const group = props.groups.find((g) => g.affiliateId === affiliateId);
  assert.deepEqual(group.entries.map((e) => e.id), [a.row.id]);
  const aside = props.setAside.filter((r) => r.affiliateId === affiliateId);
  assert.deepEqual(aside.map((r) => r.id).sort(), [...open].sort());
  assert.deepEqual(aside.map((r) => r.why).sort(), ["simulated", "simulated", "test", "test"]);
  const inQueue = props.groups.reduce((n, g) => n + Math.round(g.totalApproved * 100), 0);
  assert.equal(Math.round(props.summary.find((x) => x.status === "APPROVED").total * 100), inQueue);

  assert.equal((await payAll(affiliateId, 500)).body.code, "amount_changed");
  const r = await payAll(affiliateId, 250);
  assert.deepEqual([r.code, r.body.paidCents, r.body.rowIds], [200, 250, [a.row.id]]);
  for (const id of open) assert.equal((await read(id)).status, "APPROVED");
  assert.deepEqual([await owed(), (await pages(affiliateId)).owed], [0, 0]);
  // A pretend refund doesn't need a Super Admin either.
  await book(affiliateId);
  assert.equal((await payAll(affiliateId, 400, { reference: undefined }, plainAdmin)).code, 200);
});

/** The single-commission route, with `between` run after it has read the row and before it changes it. */
async function patchAfter(id, body, between) {
  const commissionLedger = new Proxy(db.commissionLedger, { get: (t, k) => (k === "findUnique" ? (args) => (args.select.affiliateId ? t.findUnique(args).then(async (row) => { await between(); return row; }) : t.findUnique(args)) : t[k]) });
  const slow = new Proxy(db, { get: (t, k) => (k === "commissionLedger" ? commissionLedger : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  const handler = loadServer("src/pages/api/admin/commissions/[id].ts", { ...base, "@/lib/db": { db: slow } }).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  site.session = superAdmin;
  await quiet(() => handler({ method: "PATCH", query: { id }, body, headers: {}, socket: {} }, res));
  return res;
}

test("a commission outside the marketplace that moved in the meantime isn't overwritten", { skip }, async () => {
  const affiliateId = await affiliateOf(await code(500, "0.05"));
  for (const body of [{ action: "hold" }, { action: "reverse", reason: "Wrong" }, { action: "pay", payoutBatchId: "SECOND" }]) {
    const b = await book(affiliateId);
    let paid;
    const r = await patchAfter(b.id, body, async () => { assert.equal((await payAll(affiliateId, 400, { payoutBatchId: "FIRST" })).code, 200); paid = await read(b.id); });
    assert.deepEqual([body.action, r.code, r.body.code], [body.action, 409, "commission_changed"]);
    assert.deepEqual(await read(b.id), paid);
    assert.equal(await db.auditLog.count({ where: { resourceId: b.id, action: { in: ["commission.held", "commission.reversed"] } } }), 0);
  }
  for (const [action, from] of [["approve", "PENDING"], ["release", "ON_HOLD"]]) {
    const b = await book(affiliateId, "4", from);
    const r = await patchAfter(b.id, { action }, () => db.commissionLedger.update({ where: { id: b.id }, data: { status: "REVERSED" } }));
    assert.deepEqual([action, r.code, (await read(b.id)).status], [action, 409, "REVERSED"]);
  }
});

test("pay all against hold, reverse and a single payment at the same time: paid stays paid, once", { skip }, async () => {
  const affiliateId = await affiliateOf(await code(500, "0.05"));
  const actions = [{ action: "hold" }, { action: "reverse", reason: "Wrong" }, { action: "pay" }];
  for (let i = 0; i < 45; i++) {
    const b = await book(affiliateId);
    const body = actions[i % 3];
    const [all, one] = await Promise.all([payAll(affiliateId, 400), wait(i % 8).then(() => api("admin/commissions/[id]", { as: superAdmin, id: b.id, method: "PATCH", body }))]);
    assert.deepEqual([all.code, one.code].sort(), [200, 409], body.action + ": exactly one of them wins");
    assert.equal((await read(b.id)).status, all.code === 200 ? "PAID" : { hold: "ON_HOLD", reverse: "REVERSED", pay: "PAID" }[body.action]);
    if (body.action === "hold" && one.code === 200) await db.commissionLedger.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    assert.equal((await payAll(affiliateId, 400)).body.code, "nothing_to_pay");
  }
});

test("pay all and a refund that are both under way: the second one sees what the first one did", { skip }, async () => {
  const { payAffiliateCommissions, reverseLineCommission } = loadServer("src/lib/market/commission.ts", base);
  const s = live();
  for (const first of ["refund", "payment"]) {
    const o = await earned(s);
    const hold = (fn) => inTx(async (tx) => { const r = await fn(tx); await wait(250); return r; });
    const refundIt = (tx) => reverseLineCommission(tx, { lineId: o.line.id, refundId: "mrf_ab1", amountCents: 100 });
    const payThem = (tx) => payAffiliateCommissions(tx, { affiliateId: o.affiliateId, expectedCents: 250, reference: REF, includeMarket: true }, { id: superAdmin.id });
    const [a, b] = first === "refund" ? [refundIt, payThem] : [payThem, refundIt];
    const [r1, r2] = await Promise.allSettled([hold(a), wait(100).then(() => inTx(b))]);
    assert.equal(r1.status, "fulfilled", String(r1.reason));
    if (first === "refund") assert.equal(r2.reason?.code, "amount_changed");
    else assert.equal(r2.value, 100);
    assert.deepEqual([await payable(o.line.id), await approvedCents(o.affiliateId)], first === "refund" ? [150, 150] : [-100, -100]);
    await checkLedger(assert, o.orderId);
  }
});

test("ten pay alls at once without any marketplace sales: one payment, and the others find nothing left", { skip }, async () => {
  const affiliateId = await affiliateOf(await code(500, "0.05"));
  const rows = [await book(affiliateId), await book(affiliateId), await book(affiliateId)];
  const all = await Promise.all(Array.from({ length: 10 }, () => payAll(affiliateId, 1200)));
  assert.deepEqual(all.map((r) => r.body.code ?? "paid").sort(), [...Array(9).fill("nothing_to_pay"), "paid"]);
  for (const r of rows) assert.equal(await db.auditLog.count({ where: { resourceId: r.id, action: "commission.paid" } }), 1);
});

test("pay all and a refund of the same two sales take their locks in the same order", { skip }, async () => {
  const { lockJournal } = loadServer("src/lib/market/ledger-core.ts", base);
  const s = live();
  const promoCode = await code(500, "0.05");
  const o = await sold(s, { promoCode, shops: [await liveShop(), await liveShop()], who: await user() });
  const affiliateId = await affiliateOf(promoCode);
  const due = await approvedCents(affiliateId);
  // Saved, but Stripe didn't answer. Then its parts are put in the order that used to lock the last line first.
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw timeout(); };
  assert.equal((await giveBack(s, o)).state, "waiting");
  s.fault = null;
  const [saved] = await refunds(o.orderId);
  const parts = [...saved.allocation].sort((x, y) => (x.lines[0].lineId < y.lines[0].lineId ? 1 : -1));
  await db.marketRefund.update({ where: { id: saved.id }, data: { allocation: parts } });
  const lines = parts.map((x) => x.lines[0].lineId).reverse();
  assert.ok(lines[0] < lines[1]);

  // Both have to queue for the first line, with "Pay all" in front.
  let release;
  const blocker = inTx(async (tx) => { await lockJournal(tx, "line:" + lines[0] + ":commission"); await new Promise((done) => (release = done)); });
  await wait(100);
  const paying = payAll(affiliateId, due);
  await wait(300);
  const refunding = quiet(() => refund.runRefund(s.gw, saved.id, { resumed: true, by: "system" }));
  await wait(500);
  release();
  const [p, r] = await Promise.allSettled([paying, refunding, blocker]);
  assert.equal(p.value?.code, 200, String(p.reason));
  assert.equal(r.value?.state, "done", String(r.reason));
  assert.equal(await approvedCents(affiliateId), -due);
  await checkLedger(assert, o.orderId);
});
