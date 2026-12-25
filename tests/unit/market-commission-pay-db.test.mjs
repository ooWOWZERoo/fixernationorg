// Paying a marketplace commission by hand (SP-M3d-2), against a real, throwaway Postgres.
// See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { api, base, checkLedger, code, db, giveBack, plainAdmin, prepare, rnd, skip, site, sold, stripe, superAdmin } from "./_market-money.mjs";

before(prepare);
after(disconnect);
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
  const s = stripe();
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
  const s = stripe();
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
