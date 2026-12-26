// Deciding a case on a booking that was paid as a deposit and a balance (SP-M5c with SP-M4c), against a real, throwaway
// Postgres. See _market-db.mjs for how to run it. Stripe refunds one charge at a time, so one decision can take two refunds.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, terms } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, account, audits, base, checkLedger, code, db, event, finalize, order, owed, plainAdmin, prepare, quiet, refunds, refusal, rnd, shop, sim, site, skip, stripe, superAdmin, sweep, timeout, user } from "./_market-money.mjs";

const HOUR = 3_600_000, MIN = 60_000;
const ADDRESS = { line1: "12 Hidden Lane", line2: "", city: "Carlisle", state: "PA", zip: "17013", county: "" };
const RULES = { cancelFreeHours: "48", serviceReleaseDays: "7", balanceDueDays: "7", reservationMinutes: "30" };
const POLICY = { "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "line_amount_paid", "protection.shortfallPayer": "seller_then_platform" };
let checkout, life, balance, cases, lib, views;

const cleanPolicy = () => db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } });
before(async () => {
  await prepare();
  if (skip) return;
  for (const [name, value] of Object.entries(RULES)) await db.setting.upsert({ where: { key: "market.rules." + name }, create: { key: "market.rules." + name, value }, update: { value } });
  checkout = loadServer("src/lib/market/booking-checkout.ts", base);
  life = loadServer("src/lib/market/booking-lifecycle.ts", base);
  balance = loadServer("src/lib/market/booking-balance.ts", base);
  cases = loadServer("src/lib/market/cases.ts", base);
  lib = loadServer("src/lib/market/case-decisions.ts", base);
  views = loadServer("src/lib/market/case-admin-views.ts", base);
  await db.setting.deleteMany({ where: { key: "market.payoutsPaused" } });
  await db.booking.updateMany({ where: { status: "AWAITING_BALANCE" }, data: { balanceDueAt: new Date(Date.now() + 9e9) } });
  await db.marketCase.updateMany({ where: { status: { notIn: ["RESOLVED", "WITHDRAWN"] } }, data: { status: "WITHDRAWN" } });
});
beforeEach(async () => { if (!skip) for (const [k, value] of Object.entries(POLICY)) await db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } }); });
after(async () => {
  if (!skip) { await cleanPolicy(); await db.setting.deleteMany({ where: { key: "market.payout.lastSweepAt" } }); }
  await disconnect();
});

const actor = (who) => ({ actor: { id: who.id, email: who.email }, ip: "1.2.3.4" });
const refused = (want) => (err) => { assert.equal(err.code, want, String(err)); return true; };
const plus = (at, ms) => new Date(at.getTime() + ms);

async function service({ priceCents = 10_000, depositBps = 2500, seller = {}, prepareSeller } = {}) {
  const s = await shop();
  await prepareSeller?.(s.seller.id);
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone: "UTC", tier: "TRUSTED", ...seller } });
  const c = await db.marketCategory.create({ data: { slug: "sv-" + rnd(), name: "Services", taxCode: "txcd_99999999" } });
  const territory = await db.territory.create({ data: { name: "Area " + rnd(), scope: "STATE", state: "PA" } });
  const listing = await db.marketListing.create({
    data: {
      sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Visit " + rnd(), slug: "v-" + rnd(), description: "x", categoryId: c.id, priceCents,
      variants: { create: { label: "Default" } }, serviceDetail: { create: { durationMinutes: 60, depositBps, leadTimeHours: 0 } }, territories: { create: { territoryId: territory.id } },
    },
  });
  await db.availabilityRule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ sellerId: s.seller.id, weekday, startMinute: 540, endMinute: 1020 })) });
  return { ...s, listing, depositCents: Math.floor((priceCents * depositBps + 5000) / 10_000) };
}
const start = (s, who, g, startAt) => quiet(() => checkout.startBookingCheckout(
  { listingId: s.listing.id, startAt, address: ADDRESS, promoCode: null, expectedPriceCents: s.listing.priceCents, expectedDepositCents: s.depositCents, terms, buyer: { id: who.id, email: who.email }, by: actor(who), userAgent: "test" },
  { gateway: g.gw, automaticTax: false },
));
/** A booking a week from now with its deposit paid. `affiliate` puts a 5% partner on it, which no code can do today. */
async function booked({ affiliate = false, ...opts } = {}) {
  const g = stripe(), s = await service(opts), who = await user();
  const startAt = new Date(Math.floor(Date.now() / DAY) * DAY + 7 * DAY + 10 * HOUR);
  const r = await start(s, who, g, startAt);
  if (affiliate) {
    const promoCode = await code(100, "0.05");
    const { affiliateId } = await db.promoCode.findUniqueOrThrow({ where: { code: promoCode } });
    await db.marketOrder.update({ where: { id: r.orderId }, data: { promoCode, promoAffiliateId: affiliateId } });
  }
  const o = await order(r.orderId), sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(g.store, { sessionId, transferGroup: o.transferGroup });
  assert.equal((await quiet(() => finalize(g.gw, sessionId))).state, "paid");
  site.gw = g.gw;
  return { g, s, who, startAt, bookingId: r.bookingId, orderId: r.orderId, transferGroup: o.transferGroup, sub: o.subOrders[0].id, line: o.subOrders[0].lines[0].id };
}
/** The work is done, both payments are in, and the seller has been paid out. */
async function paidOut(opts) {
  const c = await booked(opts), paidAt = plus(c.startAt, 2 * HOUR), real = Date.now, at = plus(c.startAt, HOUR + MIN);
  await quiet(() => life.completeBooking({ bookingId: c.bookingId, sellerId: c.s.seller.id, by: actor(c.s.owner), now: plus(c.startAt, HOUR) }));
  // Stripe checks a page's length against its own clock.
  const gateway = { ...c.g.gw, createCheckoutSession: async (i) => { Date.now = () => at.getTime(); try { return await c.g.gw.createCheckoutSession(i); } finally { Date.now = real; } } };
  await quiet(() => balance.payBalance({ bookingId: c.bookingId, buyer: { id: c.who.id, email: c.who.email }, by: actor(c.who) }, { gateway, automaticTax: false, now: at }));
  const { stripeCheckoutSessionId: sessionId } = await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId, kind: "BALANCE" } });
  await sim.paySimulatedSession(c.g.store, { sessionId, transferGroup: c.transferGroup });
  assert.equal((await quiet(() => finalize(c.g.gw, sessionId, paidAt))).state, "paid");
  await sweep(c.g, { now: plus(paidAt, 7 * DAY) });
  assert.equal(await owed(c.sub), 0);
  return { ...c, paidAt };
}
/** A case for all of it, with a recommendation waiting for a Super Admin. The buyer paid 7,500 and 2,500, and 351 is more than the seller can cover. */
async function dispute(opts) {
  const c = await paidOut(opts), now = plus(c.paidAt, 8 * DAY);
  const { id } = await quiet(() => cases.openCase({ buyerId: c.who.id, by: actor(c.who), now, input: { lineId: c.line, kind: "SERVICE_PROBLEM", quantity: 1, statement: "The work was not done as agreed at all" } }));
  await quiet(() => cases.sellerRespond({ caseId: id, sellerId: c.s.seller.id, userId: c.s.owner.id, action: "DECLINE", note: "We don't think so", by: actor(c.s.owner), now }));
  const d = await lib.recommend({ caseId: id, by: actor(plainAdmin), input: { outcome: "REFUND_FULL", cents: null, reason: "Not done as agreed", overrideReason: null } });
  return { ...c, caseId: id, decisionId: d.id };
}
const gw = (c) => async () => c.g.gw;
const recommend = (c, input = {}) => lib.recommend({ caseId: c.caseId, by: actor(plainAdmin), input: { outcome: "REFUND_FULL", cents: null, reason: "Not done as agreed", overrideReason: null, ...input } });
async function approve(c, decisionId = c.decisionId, waiverReason = null) {
  const p = await lib.previewApproval({ caseId: c.caseId, decisionId, waive: waiverReason !== null, by: actor(superAdmin) }, gw(c));
  return quiet(() => lib.approve({ caseId: c.caseId, decisionId, waiverReason, expectedCents: p.refundCents, expectedPlatformCents: p.pays.platformCents, expectedCardFeeCents: p.refund.ourCardFeeCents, by: actor(superAdmin) }, gw(c)));
}
const finish = (c) => quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: c.decisionId, by: actor(superAdmin) }, gw(c)));
const hourly = (c) => quiet(() => lib.resumeDecisions({}, gw(c)));
const get = (c) => db.marketCase.findUniqueOrThrow({ where: { id: c.caseId }, include: { decisions: { orderBy: { seq: "asc" } } } });
const caseHolds = (c) => db.marketPayoutHold.count({ where: { subOrderId: c.sub, reason: "CASE", releasedAt: null } });
/** Fails the refund with this place in line, counted from now. */
function failRefund(c, place, error, when = "before") {
  let n = 0;
  c.g.fault = (x) => { if (x.name === "createRefund" && x.when === when && ++n === place) throw error; };
}
const atStripe = async (c) => (await Promise.all((await db.marketPayment.findMany({ where: { orderId: c.orderId } })).map((p) => c.g.gw.listRefunds({ paymentIntentId: p.stripePaymentIntentId, limit: 100 })))).flatMap((r) => r.data).filter((r) => r.status !== "failed").map((r) => r.amountCents).sort((a, b) => a - b);
const refundedTotal = async (c) => (await db.marketPayment.aggregate({ where: { orderId: c.orderId }, _sum: { refundedCents: true } }))._sum.refundedCents;

/** Part of it went out. The case is as it was, everybody can see what's missing, and nothing else can be decided. */
async function stillOpen(c, { sent, left }) {
  await hourly(c);
  const now = await get(c);
  assert.deepEqual([now.status, now.outcome, now.marketRefundId, now.decisions[0].executedAt, now.decisions[0].failure], ["SELLER_RESPONDED", null, null, null, null]);
  assert.equal(await caseHolds(c), 1, "the hold stays");
  assert.equal((await audits(c.caseId, "market.case.refunded")).length + (await audits(c.caseId, "market.case.refund_failed")).length, 0);
  assert.equal(await account(c.orderId, "PROTECTION_EXPENSE"), 0, "we cover nothing until all of it is out");
  assert.deepEqual([await atStripe(c), await refundedTotal(c), await account(c.orderId, "REFUND_CLEARING")], [[sent], sent, -sent]);
  const v = await views.loadAdminCase(c.caseId, superAdmin);
  assert.deepEqual([v.decisions[0].rest.sentCents, v.decisions[0].rest.leftCents, v.decisions[0].rest.cameBack], [sent, left, false]);
  for (const outcome of ["REFUND_FULL", "NO_REFUND"]) await assert.rejects(recommend(c, { outcome }), refused("rest_not_sent"));
  await assert.rejects(quiet(() => lib.closeAsRefunded({ caseId: c.caseId, reason: "Paid by bank transfer", by: actor(superAdmin) }, gw(c))), refused("nothing_came_back"));
}
/** All 10,000 went back once, the case says so, and we covered the 351 once. */
async function settledOnce(c, { platform = 351, refunded = [2500, 7500], sellerOwed = 0 } = {}) {
  assert.deepEqual([await atStripe(c), await refundedTotal(c), await account(c.orderId, "REFUND_CLEARING")], [refunded, 10_000, -10_000]);
  const now = await get(c);
  assert.deepEqual([now.status, now.outcome, now.resolvedCents, now.decisions[0].executedAt !== null], ["RESOLVED", "REFUND_FULL", 10_000, true]);
  assert.equal(await caseHolds(c), 0);
  assert.deepEqual([await account(c.orderId, "PROTECTION_EXPENSE"), await owed(c.sub)], [platform, sellerOwed]);
  const trail = await audits(c.caseId, "market.case.refunded");
  assert.deepEqual(trail.map((a) => [a.metadata.refundCents, a.metadata.refundIds.length, a.metadata.platformCents]), [[10_000, 2, platform]]);
  assert.equal((await db.marketOrderLine.findUniqueOrThrow({ where: { id: c.line } })).refundedCents, 10_000);
  assert.equal((await db.marketOrder.findUniqueOrThrow({ where: { id: c.orderId } })).status, "REFUNDED");
  // Our fee and the partner's commission went back with it, to the cent.
  assert.deepEqual([await account(c.orderId, "PLATFORM_REVENUE"), await account(c.orderId, "COMMISSION_PAYABLE")], [0, 0]);
  await checkLedger(assert, c.orderId);
  assert.deepEqual(await hourly(c), { settled: 0, failed: 0 });
}

test("a decision that takes two refunds settles on both of them", { skip }, async () => {
  const c = await dispute({ affiliate: true });
  assert.deepEqual(await approve(c), { state: "done", failure: null });
  assert.equal(c.g.made("createRefund").length, 2);
  await settledOnce(c);
});

test("when Stripe refuses the second refund the case stays open, and two people sending the rest at once send it once", { skip }, async () => {
  const c = await dispute({ affiliate: true });
  failRefund(c, 2, refusal("charge_expired_for_capture"));
  assert.equal((await approve(c)).state, "part");
  c.g.fault = null;
  await stillOpen(c, { sent: 7500, left: 2500 });
  const { CaseDecisions } = loadServer("src/components/admin/market/CaseDecisions.tsx", base);
  const html = async (isSuper) => renderToStaticMarkup(React.createElement(CaseDecisions, { c: JSON.parse(JSON.stringify(await views.loadAdminCase(c.caseId, superAdmin))), url: "/x", isSuper, reload() {} }));
  assert.match(await html(true), /\$75\.00 went through and \$25\.00 still has to be sent/);
  assert.match(await html(true), /Send the missing \$25\.00/);
  assert.doesNotMatch(await html(false), /Send the missing/);
  // Somebody who joins the shop while they're sending it is stopped too.
  const joins = async () => { await db.sellerMember.create({ data: { sellerId: c.s.seller.id, userId: superAdmin.id, role: "STAFF" } }); return c.g.gw; };
  try { await assert.rejects(quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: c.decisionId, by: actor(superAdmin) }, joins)), refused("own_case")); }
  finally { await db.sellerMember.deleteMany({ where: { userId: superAdmin.id } }); }
  assert.equal((await refunds(c.orderId)).length, 2);
  const results = await Promise.all([finish(c), finish(c), finish(c)]);
  assert.ok(results.some((r) => r.state === "done"), JSON.stringify(results));
  await settledOnce(c);
  assert.equal((await refunds(c.orderId)).length, 3, "one new try");
  assert.deepEqual(await finish(c), { state: "done", failure: null });
});

test("a second refund with no clear answer is finished by the hourly run, or stays missing when Stripe says no", { skip }, async () => {
  const clear = await dispute();
  failRefund(clear, 2, timeout(), "after");
  assert.equal((await approve(clear)).state, "waiting");
  clear.g.fault = null;
  assert.equal(await caseHolds(clear), 1);
  assert.deepEqual(await hourly(clear), { settled: 1, failed: 0 });
  await settledOnce(clear);
  const c = await dispute();
  failRefund(c, 2, timeout());
  assert.equal((await approve(c)).state, "waiting");
  failRefund(c, 1, refusal("charge_expired_for_capture"));
  assert.deepEqual(await hourly(c), { settled: 0, failed: 0 });
  c.g.fault = null;
  await stillOpen(c, { sent: 7500, left: 2500 });
  assert.ok(await db.notification.count({ where: { userId: superAdmin.id, title: "A marketplace refund failed", body: { contains: "from the buyer's case" }, link: { contains: c.orderId } } }));
  assert.equal((await finish(c)).state, "done");
  await settledOnce(c);
});

test("when the first refund is refused and the second goes through, only the first is sent again", { skip }, async () => {
  const c = await dispute({ affiliate: true });
  failRefund(c, 1, refusal("charge_expired_for_capture"));
  assert.equal((await approve(c)).state, "part");
  c.g.fault = null;
  await stillOpen(c, { sent: 2500, left: 7500 });
  // Refused once more, and then it works.
  failRefund(c, 1, refusal("charge_expired_for_capture"));
  assert.equal((await finish(c)).state, "part");
  c.g.fault = null;
  await stillOpen(c, { sent: 2500, left: 7500 });
  assert.equal((await finish(c)).state, "done");
  await settledOnce(c);
});

test("when both are refused the decision failed, and a new one refunds everything once", { skip }, async () => {
  const c = await dispute();
  c.g.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw refusal("charge_expired_for_capture"); };
  assert.equal((await approve(c)).state, "failed");
  c.g.fault = null;
  await assert.rejects(finish(c), refused("decision_failed"));
  assert.equal((await approve(c, (await recommend(c)).id)).state, "done");
  assert.deepEqual([await atStripe(c), await account(c.orderId, "PROTECTION_EXPENSE"), (await get(c)).status], [[2500, 7500], 351, "RESOLVED"]);
});

test("a refund we were told was refused but Stripe made is found before the rest is sent", { skip }, async () => {
  const c = await dispute();
  failRefund(c, 2, refusal("odd"), "after");
  assert.equal((await approve(c)).state, "part");
  c.g.fault = null;
  const made = c.g.made("createRefund").length;
  assert.equal((await finish(c)).state, "done");
  assert.equal(c.g.made("createRefund").length, made, "nothing was sent again");
  await settledOnce(c);
});

test("one we thought had failed on a decision that failed can turn up, and only the other is sent", { skip }, async () => {
  const c = await dispute();
  let n = 0;
  c.g.fault = ({ name, when }) => { if (name === "createRefund" && when === (n === 0 ? "after" : "before")) { n += 1; throw refusal("odd"); } };
  assert.equal((await approve(c)).state, "failed");
  c.g.fault = null;
  const next = await recommend(c);
  await assert.rejects(quiet(() => lib.approve({ caseId: c.caseId, decisionId: next.id, waiverReason: null, expectedCents: 10_000, expectedPlatformCents: 351, expectedCardFeeCents: 0, by: actor(superAdmin) }, gw(c))), refused("rest_not_sent"));
  assert.equal((await finish(c)).state, "done");
  await settledOnce(c);
});

/** The bank sends one back while we're still taking the money from the seller. */
async function oneCameBack(waiverReason = null) {
  const c = await dispute();
  c.g.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  assert.equal((await approve(c, c.decisionId, waiverReason)).state, "finishing");
  const row = (await refunds(c.orderId)).find((r) => r.amountCents === 2500);
  const p = await db.marketPayment.findUniqueOrThrow({ where: { id: row.paymentId } });
  const key = "market.sim." + row.stripeRefundId;
  await c.g.store.set(key, JSON.stringify({ ...JSON.parse(await c.g.store.get(key)), status: "failed" }));
  assert.equal((await event(c.g, "refund.failed", { id: row.stripeRefundId, charge: p.stripeChargeId, payment_intent: p.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: row.id } })).status, 200);
  c.g.fault = null;
  await db.$executeRaw`UPDATE "MarketTransferReversal" SET "createdAt" = NOW() - INTERVAL '11 minutes' WHERE "status" = 'PENDING'`;
  await hourly(c);
  assert.deepEqual([(await get(c)).status, await caseHolds(c), await atStripe(c)], ["SELLER_RESPONDED", 1, [7500]]);
  assert.deepEqual((({ sentCents, leftCents, cameBack }) => [sentCents, leftCents, cameBack])((await views.loadAdminCase(c.caseId, superAdmin)).decisions[0].rest), [7500, 2500, true]);
  return c;
}

test("one of two that the bank sends back is sent again without charging anybody twice", { skip }, async () => {
  const c = await oneCameBack();
  const both = await Promise.all([finish(c), finish(c)]);
  assert.ok(both.some((r) => r.state === "done"), JSON.stringify(both));
  await settledOnce(c);
});

test("a card fee we took over is taken over once for each charge, also when one is sent again", { skip }, async () => {
  const c = await oneCameBack("We listed it wrong");
  assert.equal((await finish(c)).state, "done");
  // The two card fees are the 351. We carry them as a card fee, so there is no shortfall left to cover.
  assert.equal(await account(c.orderId, "PROCESSING_EXPENSE"), 351);
  await settledOnce(c, { platform: 0 });
});

test("a case can be closed by hand when the missing part came back and the buyer has their money", { skip }, async () => {
  const c = await oneCameBack();
  const close = () => quiet(() => lib.closeAsRefunded({ caseId: c.caseId, reason: "Paid by bank transfer", by: actor(superAdmin) }, gw(c)));
  const both = await Promise.allSettled([close(), close()]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1, JSON.stringify(both));
  // We take nothing back for a refund that failed, so the seller owes that part and their next payout covers it.
  await settledOnce(c, { refunded: [7500], sellerOwed: -1774 });
  assert.equal((await views.loadAdminCase(c.caseId, superAdmin)).cameBack, null);
  assert.equal((await audits(c.caseId, "market.case.refunded"))[0].metadata.closedByHand, true);
});

// ---- A bounce after the case was settled (SP-M5d) ----

const byAmount = async (c, cents) => (await refunds(c.orderId)).find((r) => r.amountCents === cents && r.status !== "FAILED");
/** The bank sends back a refund that had gone through. Stripe says it twice. */
async function sendBack(c, row) {
  const p = await db.marketPayment.findUniqueOrThrow({ where: { id: row.paymentId } });
  const key = "market.sim." + row.stripeRefundId;
  await c.g.store.set(key, JSON.stringify({ ...JSON.parse(await c.g.store.get(key)), status: "failed" }));
  for (let i = 0; i < 2; i++) assert.equal((await event(c.g, "refund.failed", { id: row.stripeRefundId, charge: p.stripeChargeId, payment_intent: p.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: row.id } })).status, 200);
}
const rest = async (c) => (({ sentCents, leftCents, cameBack }) => [sentCents, leftCents, cameBack])((await views.loadAdminCase(c.caseId, superAdmin)).decisions[0].rest);

for (const [which, cents, sent] of [["balance's", 7500, 2500], ["deposit's", 2500, 7500]]) {
  test("the " + which + " refund bounces after the case settled: it opens again and only that part is sent, once", { skip }, async () => {
    const c = await dispute({ affiliate: true });
    assert.equal((await approve(c)).state, "done");
    await settledOnce(c);
    const executedAt = (await get(c)).decisions[0].executedAt;
    await sendBack(c, await byAmount(c, cents));
    const open = await get(c);
    assert.deepEqual([open.status, open.outcome, open.marketRefundId, open.decisions[0].failure, await caseHolds(c)], ["ESCALATED", null, null, null, 1]);
    assert.equal((await audits(c.caseId, "market.case.reopened")).length, 1);
    assert.deepEqual(await rest(c), [sent, cents, true]);
    // Nobody can change it, decide something else or be paid twice in the meantime, and the hourly run leaves it alone.
    await assert.rejects(quiet(() => cases.buyerAct({ caseId: c.caseId, buyerId: c.who.id, action: "WITHDRAW", by: actor(c.who) })), refused("being_decided"));
    await assert.rejects(recommend(c), refused("rest_not_sent"));
    assert.deepEqual(await hourly(c), { settled: 0, failed: 0 });
    assert.deepEqual(await atStripe(c), [sent]);
    // Cut off, and finished by the hourly run.
    failRefund(c, 1, timeout(), "after");
    assert.equal((await finish(c)).state, "waiting");
    c.g.fault = null;
    assert.deepEqual(await hourly(c), { settled: 1, failed: 0 });
    const now = await get(c);
    assert.deepEqual([now.status, now.outcome, now.decisions[0].executedAt.getTime(), await caseHolds(c)], ["RESOLVED", "REFUND_FULL", executedAt.getTime(), 0]);
    assert.deepEqual([await atStripe(c), await refundedTotal(c), await account(c.orderId, "REFUND_CLEARING")], [[2500, 7500], 10_000, -10_000]);
    assert.deepEqual([await account(c.orderId, "PROTECTION_EXPENSE"), await owed(c.sub), await account(c.orderId, "PLATFORM_REVENUE"), await account(c.orderId, "COMMISSION_PAYABLE")], [351, 0, 0, 0]);
    assert.equal((await views.loadAdminCase(c.caseId, superAdmin)).cameBack, null);
    assert.equal((await finish(c)).state, "done");
    await checkLedger(assert, c.orderId);
  });
}

test("both refunds bounce after the case settled: both are sent again, or it's closed by hand", { skip }, async () => {
  for (const byHand of [false, true]) {
    const c = await dispute();
    assert.equal((await approve(c)).state, "done");
    for (const r of await refunds(c.orderId)) await sendBack(c, r);
    assert.deepEqual([(await get(c)).status, (await audits(c.caseId, "market.case.reopened")).length, await rest(c)], ["ESCALATED", 1, [0, 10_000, true]]);
    if (byHand) assert.equal((await quiet(() => lib.closeAsRefunded({ caseId: c.caseId, reason: "Paid by bank transfer", by: actor(superAdmin) }, gw(c)))).state, "done");
    else assert.ok((await Promise.all([finish(c), finish(c)])).some((r) => r.state === "done"));
    assert.deepEqual([(await get(c)).status, await caseHolds(c), await atStripe(c), await refundedTotal(c)], ["RESOLVED", 0, byHand ? [] : [2500, 7500], 10_000]);
    assert.deepEqual([await account(c.orderId, "PROTECTION_EXPENSE"), await owed(c.sub), (await views.loadAdminCase(c.caseId, superAdmin)).cameBack], [351, 0, null]);
    await checkLedger(assert, c.orderId);
  }
});

test("a real bank dispute stops the missing part, and an inquiry doesn't, because then it's the full refund", { skip }, async () => {
  const lib2 = loadServer("src/lib/market/chargebacks.ts", base);
  const c = await dispute();
  assert.equal((await approve(c)).state, "done");
  await sendBack(c, await byAmount(c, 2500));
  const { stripeChargeId } = await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId, kind: "DEPOSIT" } });
  const d = await sim.openSimulatedDispute(c.g.store, { chargeId: stripeChargeId, seed: rnd(), inquiry: true });
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  const reasons = async () => (await db.marketPayoutHold.findMany({ where: { subOrderId: c.sub, releasedAt: null } })).map((h) => h.reason).sort();
  assert.deepEqual(await reasons(), ["CASE", "CHARGEBACK", "SELLER_REVIEW"]);
  await sim.decideSimulatedDispute(c.g.store, d.id, "escalate");
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  const made = c.g.made("createRefund").length;
  await assert.rejects(finish(c), refused("chargeback_open"));
  assert.equal(c.g.made("createRefund").length, made);
  await sim.decideSimulatedDispute(c.g.store, d.id, "win");
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  assert.deepEqual(await reasons(), ["CASE", "SELLER_REVIEW"], "winning lifts only the dispute's own hold");
  const e = await sim.openSimulatedDispute(c.g.store, { chargeId: stripeChargeId, seed: rnd(), inquiry: true });
  await quiet(() => lib2.syncChargeback(c.g.gw, e.id));
  assert.equal((await finish(c)).state, "done");
  assert.deepEqual(await atStripe(c), [2500, 7500]);
  assert.deepEqual(await reasons(), ["CHARGEBACK", "SELLER_REVIEW"], "settling the case lifts only its own hold");
});

test("a lost dispute on a deposit takes back the deposit's commission and no more than was paid, and a late win returns it", { skip }, async () => {
  const lib2 = loadServer("src/lib/market/chargebacks.ts", base);
  for (const [k, value] of Object.entries({ "disputes.lossBearer": "seller_all", "disputes.reversalTiming": "after_loss_or_accept" })) await db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } });
  const c = await booked({ affiliate: true });
  const before = await account(c.orderId, "COMMISSION_PAYABLE");
  assert.ok(before < 0);
  const { stripeChargeId } = await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId } });
  const d = await sim.openSimulatedDispute(c.g.store, { chargeId: stripeChargeId, seed: rnd() });
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  await sim.decideSimulatedDispute(c.g.store, d.id, "lose");
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  assert.ok((await db.marketChargeback.findUniqueOrThrow({ where: { stripeDisputeId: d.id } })).lostAt);
  assert.equal(await account(c.orderId, "COMMISSION_PAYABLE"), 0);
  await sim.decideSimulatedDispute(c.g.store, d.id, "win");
  await quiet(() => lib2.syncChargeback(c.g.gw, d.id));
  assert.equal(await account(c.orderId, "COMMISSION_PAYABLE"), before);
  await checkLedger(assert, c.orderId);

  // The balance's commission has a row of its own when the deposit's was already paid out.
  const { commissionLedger } = db;
  const p = await booked({ affiliate: true });
  await commissionLedger.updateMany({ where: { sourceRef: p.line }, data: { status: "PAID" } });
  const row = await db.marketOrderLine.findUniqueOrThrow({ where: { id: p.line } });
  const commission = loadServer("src/lib/market/commission.ts", base);
  const o = await order(p.orderId);
  await db.$transaction((tx) => commission.accrueCommissionTopUp(tx, { orderId: p.orderId, subOrderId: p.sub, lineId: p.line, sellerId: p.s.seller.id, affiliateId: o.promoAffiliateId, promoCode: o.promoCode, buyerUserId: p.who.id, listCents: 10_000, feeCents: row.platformFeeCents, commissionCapBps: null, simulated: true }));
  const all = await account(p.orderId, "COMMISSION_PAYABLE");
  const id = "mcb_" + rnd().replace(/[^0-9a-f]/g, "0");
  await db.$transaction((tx) => commission.reverseLineCommission(tx, { lineId: p.line, refundId: id, amountCents: 0 - all }));
  assert.deepEqual([await account(p.orderId, "COMMISSION_PAYABLE"), (await commissionLedger.findMany({ where: { sourceRef: { startsWith: p.line } } })).length], [0, 3]);
  for (const want of ["restored", "nothing"]) assert.equal(await db.$transaction((tx) => commission.restoreLineCommission(tx, { lineId: p.line, chargebackId: id })), want);
  assert.equal(await account(p.orderId, "COMMISSION_PAYABLE"), all);
});
