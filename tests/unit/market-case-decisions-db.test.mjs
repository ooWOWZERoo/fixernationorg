// Deciding buyer cases (SP-M5c) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
// `db push` leaves out the checks and the trigger, so this file adds them from the migration.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import {
  account, api, audits, base, by, checkLedger, db, event, giveBack, holds, owed, pay, plainAdmin, prepare, quiet, refunds, refusal, reversals, rnd, shop, skip, sold, stripe, superAdmin, timeout, transfers, user, site,
} from "./_market-money.mjs";

const POLICY = { "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "line_amount_paid", "protection.shortfallPayer": "seller_then_platform" };
const SQL = fs.readFileSync(new URL("../../prisma/migrations/20270117_market_m5c_case_decisions/migration.sql", import.meta.url), "utf8");
const REASON = "The photos show it came broken";
let cases, lib, views, s, other;

const policy = async (over = {}) => { for (const [k, value] of Object.entries({ ...POLICY, ...over })) { const key = "market.policy." + k; if (value === null) await db.setting.deleteMany({ where: { key } }); else await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } }); } };
const clean = () => db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } });
before(async () => {
  await prepare();
  if (skip) return;
  // Cases can only be opened with the marketplace on. Everything decided here works with it off.
  cases = loadServer("src/lib/market/cases.ts", base);
  lib = loadServer("src/lib/market/case-decisions.ts", base);
  views = { ...loadServer("src/lib/market/case-admin-views.ts", base), ...loadServer("src/lib/market/case-views.ts", base) };
  other = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "SUPER_ADMIN" } });
  // What an earlier run left open.
  await db.marketCase.updateMany({ where: { status: { notIn: ["RESOLVED", "WITHDRAWN"] } }, data: { status: "WITHDRAWN" } });
  if (!(await db.$queryRaw`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'MarketCaseDecision_guard'`).length) {
    await db.$executeRawUnsafe(SQL.match(/CREATE FUNCTION[\s\S]+?\$\$;/)[0]);
    for (const t of SQL.match(/CREATE TRIGGER[^;]+;|ALTER TABLE "MarketCaseDecision" ADD CONSTRAINT[^;]+CHECK[^;]+;/g)) await db.$executeRawUnsafe(t);
  }
});
beforeEach(async () => { if (skip) return; await clean(); await policy(); s = stripe(); site.gw = null; });
after(async () => { if (!skip) await clean(); await disconnect(); });

const byOf = (u) => ({ actor: { id: u.id, email: u.email }, ip: "1.2.3.4" });
const code = (want) => (err) => { assert.equal(err.code, want, err.message); return true; };
const gw = async () => s.gw;
const get = (id) => db.marketCase.findUniqueOrThrow({ where: { id }, include: { decisions: { orderBy: { seq: "asc" } }, messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
const activeHolds = async (sub) => (await db.marketPayoutHold.findMany({ where: { subOrderId: sub, releasedAt: null }, orderBy: { placedAt: "asc" } })).map((h) => h.reason);
/** A delivered order with a case the seller has answered. 5,000 for the item, 1,000 shipping, and 5,046 owed to the seller. */
async function dispute({ order, kind = "NOT_AS_DESCRIBED", ask, answer = "DECLINE", before, ...opts } = {}) {
  const who = await user();
  const o = { ...(order ?? (await sold(s, { who, ...opts }))), who };
  const buyerId = (await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } })).buyerId;
  await before?.(o);
  const line = await db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: o.sub }, orderBy: { id: "asc" } });
  const { id } = await quiet(() => cases.openCase({ buyerId, by: byOf({ id: buyerId }), input: { lineId: line.id, kind, quantity: 1, statement: "The lid was cracked right across", requestedCents: ask } }));
  if (answer) await quiet(() => cases.sellerRespond({ caseId: id, sellerId: o.seller.id, userId: o.owner.id, action: answer, note: "We don't think so", by: byOf(o.owner) }));
  return { ...o, buyerId, line, caseId: id };
}
const recommend = (c, input = {}, who = plainAdmin) => lib.recommend({ caseId: c.caseId, by: byOf(who), input: { outcome: "REFUND_FULL", cents: null, reason: REASON, overrideReason: null, ...input } });
const preview = (c, decisionId, waive = false, who = superAdmin) => lib.previewApproval({ caseId: c.caseId, decisionId, waive, by: byOf(who) }, gw);
async function approve(c, decisionId, { waiverReason = null, who = superAdmin, seen } = {}) {
  const p = seen ?? (await preview(c, decisionId, waiverReason !== null, who));
  return quiet(() => lib.approve({ caseId: c.caseId, decisionId, waiverReason, expectedCents: p.refundCents, expectedPlatformCents: p.pays?.platformCents ?? 0, expectedCardFeeCents: p.refund?.ourCardFeeCents ?? 0, by: byOf(who) }, gw));
}
/** The ledger, our totals and the simulated Stripe agree on what the buyer got, once. */
async function refundedOnce(c, cents) {
  assert.equal(await account(c.orderId, "REFUND_CLEARING"), -cents);
  assert.equal((await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId } })).refundedCents, cents);
  const [{ stripePaymentIntentId }] = await db.marketPayment.findMany({ where: { orderId: c.orderId } });
  assert.deepEqual((await s.gw.listRefunds({ paymentIntentId: stripePaymentIntentId, limit: 100 })).data.map((r) => r.amountCents), [cents]);
  await checkLedger(assert, c.orderId);
}
const PLATFORM = async (c) => account(c.orderId, "PROTECTION_EXPENSE");
/** Something the seller already owes us on this order from before. */
const oldDebt = async (o, cents) => {
  const part = { type: "ADJUSTMENT", orderId: o.orderId, subOrderId: o.sub, sellerId: o.seller.id };
  await loadServer("src/lib/market/ledger.ts", base).postJournal({ journalId: "test:" + rnd(), simulated: true, entries: [{ ...part, account: "SELLER_PAYABLE", amountCents: cents }, { ...part, account: "PLATFORM_REVENUE", amountCents: -cents }] }, { actor: "system" });
};
const overspent = (c) => db.notification.count({ where: { userId: superAdmin.id, title: "A case cost more than was approved", link: "/admin/market/cases/" + c.caseId } });
/** A claim for everything the buyer paid. The seller's 5,046 can't cover the 5,250 it costs them. */
const everything = async (over = {}) => { await policy({ "protection.claimCap": "order_amount_paid" }); return dispute({ ask: 6000, ...over }); };

test("an admin recommends, a Super Admin approves, and the buyer is refunded once with everything recorded", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  assert.equal(s.made("createRefund").length, 0, "a recommendation moves nothing");
  assert.deepEqual(await activeHolds(c.sub), ["CASE"]);
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: c.sub, reason: "MANUAL", note: "Test hold", by: "system", now: new Date() }));
  mails.length = 0;
  const p = await preview(c, d.id);
  assert.deepEqual([p.refundCents, p.pays.costCents, p.pays.unsentCents, p.pays.platformCents], [5000, 4250, 4250, 0]);
  assert.deepEqual(await approve(c, d.id, { seen: p }), { state: "done", failure: null });
  await refundedOnce(c, 5000);
  const after = await get(c.caseId);
  const [r] = await refunds(c.orderId);
  assert.deepEqual([after.status, after.outcome, after.resolvedCents, after.resolvedBy, after.marketRefundId, r.nonce], ["RESOLVED", "REFUND_FULL", 5000, superAdmin.id, r.id, after.decisions[0].refundNonce]);
  assert.deepEqual(await activeHolds(c.sub), ["MANUAL"], "only this case's hold is lifted");
  const trail = await audits(c.caseId);
  for (const a of ["market.case.recommended", "market.case.approved", "market.case.refunded"]) assert.equal(trail.filter((t) => t.action === a).length, 1, a);
  assert.ok(!JSON.stringify([trail, mails, await audits(r.id)]).includes(REASON), "the reason stays on the case");
  assert.deepEqual(mails.filter((m) => m.text.includes(c.caseId)).map((m) => m.to).sort(), [c.who.email, c.owner.email].sort());
  for (const [side, userId] of [["BUYER", c.buyerId], ["SELLER", c.owner.id]]) {
    const v = await views.loadCase(c.caseId, { side, userId });
    assert.deepEqual([v.resolution.outcome, v.resolution.cents, v.resolution.reason], ["REFUND_FULL", 5000, REASON]);
    assert.ok(!JSON.stringify(v).includes(superAdmin.id) && !JSON.stringify(v).includes(plainAdmin.id), "nobody is told who decided");
  }
});

test("the routes: anyone else is turned away, an admin can only recommend, and a Super Admin can approve", { skip }, async () => {
  const c = await dispute();
  site.gw = s.gw;
  const route = (name, as, body, method = "POST") => api("admin/market/cases/" + name, { as, id: c.caseId, body, method });
  const input = { outcome: "REFUND_FULL", cents: null, reason: REASON, overrideReason: null };
  for (const as of [null, { id: c.owner.id, email: c.owner.email, adminRole: "NONE" }]) {
    assert.ok([401, 403].includes((await route("[id]/recommend", as, input)).code));
    assert.ok([401, 403].includes((await route("[id]/index", as, undefined, "GET")).code));
    assert.ok([401, 403].includes((await route("index", as, undefined, "GET")).code));
    assert.ok([401, 403].includes((await route("[id]/notes", as, { body: "Hi" })).code));
  }
  const made = await route("[id]/recommend", plainAdmin, input);
  assert.equal(made.code, 201);
  const decisionId = made.body.id;
  const confirm = { action: "confirm", decisionId, waiverReason: null, expectedCents: 5000, expectedPlatformCents: 0, expectedCardFeeCents: 0 };
  for (const body of [confirm, { action: "preview", decisionId, waive: false }, { action: "finish", decisionId }]) assert.equal((await route("[id]/approve", plainAdmin, body)).code, 403);
  assert.equal(s.made("createRefund").length, 0);
  assert.equal((await route("[id]/approve", superAdmin, { ...confirm, expectedCents: 4999 })).body.code, "decision_changed");
  assert.equal((await route("[id]/approve", superAdmin, { ...confirm, expectedPlatformCents: 1 })).body.code, "decision_changed");
  assert.deepEqual((await route("[id]/approve", superAdmin, confirm)).body, { result: { state: "done", failure: null } });
  await refundedOnce(c, 5000);
});

test("two people approving at once refund once", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  const both = await Promise.allSettled([approve(c, d.id, { seen }), approve(c, d.id, { seen, who: other }), approve(c, d.id, { seen })]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  await refundedOnce(c, 5000);
  assert.equal((await audits(c.caseId, "market.case.approved")).length, 1);
  assert.equal((await audits(c.caseId, "market.case.refunded")).length, 1);
  await assert.rejects(approve(c, d.id, { seen }), (e) => ["not_waiting", "case_closed"].includes(e.code));
});

test("when Stripe refuses, the case stays open with the error, and a new try refunds once", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw refusal("charge_expired_for_capture"); };
  const r = await approve(c, d.id);
  assert.equal(r.state, "failed");
  let now = await get(c.caseId);
  assert.deepEqual([now.status, now.outcome, now.decisions[0].executedAt], ["SELLER_RESPONDED", null, null]);
  assert.ok(now.decisions[0].failure);
  assert.deepEqual(await activeHolds(c.sub), ["CASE"]);
  assert.equal((await audits(c.caseId, "market.case.refund_failed")).length, 1);
  assert.equal(await account(c.orderId, "REFUND_CLEARING"), 0);
  await assert.rejects(quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: d.id, by: by() }, gw)), code("decision_failed"));
  s.fault = null;
  const again = await recommend(c);
  assert.equal((await approve(c, again.id)).state, "done");
  await refundedOnce(c, 5000);
  now = await get(c.caseId);
  assert.notEqual(now.decisions[0].refundNonce, now.decisions[1].refundNonce);
  assert.deepEqual(now.decisions.map((x) => x.executedAt !== null), [false, true]);
});

test("a refund we were told had failed but Stripe made is found before another one is sent", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw refusal("odd"); };
  assert.equal((await approve(c, d.id)).state, "failed");
  s.fault = null;
  const again = await recommend(c);
  await assert.rejects(approve(c, again.id), (e) => ["case_closed", "refunded_already", "amount_changed"].includes(e.code));
  assert.equal(s.made("createRefund").length, 1);
  await refundedOnce(c, 5000);
  assert.equal((await get(c.caseId)).status, "RESOLVED");
});

test("an unclear answer leaves the case open, blocks everything else on it, and the hourly run settles it", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw timeout(); };
  assert.equal((await approve(c, d.id)).state, "waiting");
  assert.equal((await get(c.caseId)).status, "SELLER_RESPONDED");
  await assert.rejects(recommend(c, { outcome: "NO_REFUND" }), code("already_running"));
  await assert.rejects(quiet(() => cases.buyerAct({ caseId: c.caseId, buyerId: c.buyerId, action: "WITHDRAW", by: byOf(c.who) })), code("being_decided"));
  s.fault = null;
  const report = await quiet(() => lib.resumeDecisions({}, gw));
  assert.deepEqual([report.settled, report.failed], [1, 0]);
  await refundedOnce(c, 5000);
  assert.equal((await get(c.caseId)).status, "RESOLVED");
  assert.equal(s.made("createRefund").length, 1);
  assert.deepEqual(await quiet(() => lib.resumeDecisions({}, gw)), { settled: 0, failed: 0 });
});

test("an approval cut off before its refund waits two minutes, then a Super Admin finishes it, and the hourly run never starts it", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  await db.marketCaseDecision.update({ where: { id: d.id }, data: { approvedBy: superAdmin.id, approvedAt: new Date(), approvedRefundCents: 5000, approvedPlatformCents: 0, shortfallPayer: "seller_then_platform" } });
  const finish = (now) => quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: d.id, by: byOf(other), now }, gw));
  await assert.rejects(finish(), code("already_running"));
  await quiet(() => lib.resumeDecisions({}, gw));
  assert.equal(s.made("createRefund").length, 0);
  const later = new Date(Date.now() + 121_000);
  assert.deepEqual((await Promise.all([finish(later), finish(later)])).map((r) => r.state), ["done", "done"]);
  await refundedOnce(c, 5000);
  assert.equal((await get(c.caseId)).resolvedBy, superAdmin.id);
});

test("what the seller can't cover, we do, and the ledger says so", { skip }, async () => {
  const c = await everything();
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.refundCents, p.pays], [6000, { costCents: 5250, reserveCents: 0, takeBackCents: 0, unsentCents: 5046, nextPayoutCents: 0, owedCents: 0, platformCents: 204 }]);
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  await refundedOnce(c, 6000);
  assert.equal(await PLATFORM(c), 204);
  assert.equal(await owed(c.sub), 0);
  const rows = await db.marketLedgerEntry.findMany({ where: { journalId: "case:" + c.caseId + ":protection" } });
  assert.deepEqual(rows.map((r) => [r.account, r.amountCents, r.type, r.stripeRef]).sort(), [["PROTECTION_EXPENSE", 204, "PROTECTION", null], ["SELLER_PAYABLE", -204, "PROTECTION", null]]);
});

test("the reserve goes first, then what was sent, and we cover only the rest", { skip }, async () => {
  await policy({ "reserves.newSellerBps": "1000", "reserves.releaseDays": "90" });
  const sh = await shop();
  await db.commercialTerms.create({ data: { scope: "SELLER", scopeRef: sh.seller.id, version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", reserveBps: 1000, reserveReleaseDays: 90 } });
  const c = await everything({ shops: [sh], before: (o) => pay(s, o.sub) });
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual(p.pays, { costCents: 5250, reserveCents: 404, takeBackCents: 4642, unsentCents: 0, nextPayoutCents: 0, owedCents: 0, platformCents: 204 });
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub), await account(c.orderId, "SELLER_RESERVE")], [204, 0, 0]);
  assert.deepEqual((await reversals(c.sub)).map((r) => [r.status, r.amountCents]), [["SENT", 4642]]);
  await refundedOnce(c, 6000);
});

test("we cover this refund's shortfall and never a debt from before it", { skip }, async () => {
  await policy({ "reserves.newSellerBps": "1000", "reserves.releaseDays": "90" });
  for (const waiverReason of [null, "We listed it wrong"]) {
    const sh = await shop();
    await db.commercialTerms.create({ data: { scope: "SELLER", scopeRef: sh.seller.id, version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", reserveBps: 1000, reserveReleaseDays: 90 } });
    const c = await everything({ shops: [sh], before: async (o) => { await pay(s, o.sub); await oldDebt(o, 1000); } });
    assert.equal((await approve(c, (await recommend(c)).id, { waiverReason })).state, "done");
    assert.deepEqual([await PLATFORM(c), await owed(c.sub), await overspent(c)], [waiverReason ? 0 : 204, -1000, 0]);
    await checkLedger(assert, c.orderId);
  }
});

test("money needed for the seller's older debts isn't counted twice", { skip }, async () => {
  const c = await everything();
  await sold(s, { shops: c.sellers });
  await oldDebt(await sold(s, { shops: c.sellers }), 5046 + 5000);
  const { pays } = await preview(c, (await recommend(c)).id);
  assert.deepEqual([pays.nextPayoutCents, pays.platformCents], [46, 158]);
});

test("a decision whose refund is alive is never marked as failed", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw timeout(); };
  await approve(c, d.id);
  s.fault = null;
  let asked = 0;
  // Somebody switches Stripe's mode between the first check and the refund's own.
  const turning = { ...s.gw, get kind() { return asked++ === 0 ? "simulated" : "live"; } };
  await assert.rejects(quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: d.id, by: by() }, async () => turning)), code("wrong_stripe_mode"));
  assert.equal((await get(c.caseId)).decisions[0].failure, null);
  assert.equal((await quiet(() => lib.finishDecision({ caseId: c.caseId, decisionId: d.id, by: by() }, gw))).state, "done");
  await refundedOnce(c, 5000);
});

test("a claim for the item never spills over to the shipping when less of the item is left", { skip }, async () => {
  const c = await dispute({ items: [[{}, 2]] });
  const d = await recommend(c);
  await giveBack(s, c, { lines: [{ lineId: c.line.id, cents: 6000 }] });
  await assert.rejects(preview(c, d.id), code("amount_changed"));
});

test("money we still hold for the seller on another order is used before ours, and comes out of that payout", { skip }, async () => {
  const c = await everything();
  const next = await sold(s, { shops: c.sellers });
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.pays.nextPayoutCents, p.pays.platformCents], [204, 0]);
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub)], [0, -204]);
  assert.equal((await pay(s, next.sub)).offsetCents, 204);
  assert.deepEqual([await owed(c.sub), (await transfers(next.sub))[0].amountCents], [0, 5046 - 204]);
  await checkLedger(assert, c.orderId, next.orderId);
});

test("money on another order that's held, or already on its way, isn't counted", { skip }, async () => {
  const c = await everything();
  const held = await sold(s, { shops: c.sellers });
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: held.sub, reason: "MANUAL", note: "Test hold", by: "system", now: new Date() }));
  const going = await sold(s, { shops: c.sellers });
  s.fault = ({ name, when }) => { if (name === "createTransfer" && when === "after") throw timeout(); };
  await pay(s, going.sub);
  s.fault = null;
  assert.equal((await preview(c, (await recommend(c)).id)).pays.platformCents, 204);
});

test("when the policy says only the seller pays, or it's a return, the debt stays with the seller", { skip }, async () => {
  const c = await everything();
  await policy({ "protection.shortfallPayer": "seller_only" });
  const d = await recommend(c);
  assert.equal((await approve(c, d.id)).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub)], [0, -204]);
  // A return doesn't need the policy at all.
  await policy({ "protection.shortfallPayer": null });
  const r = await dispute({ kind: "RETURN", answer: null, before: (o) => giveBack(s, o, { shipping: [{ subOrderId: o.sub, cents: 1000 }] }) });
  await db.marketCase.update({ where: { id: r.caseId }, data: { status: "RETURN_RECEIVED", returnReceivedAt: new Date() } });
  const rd = await recommend(r);
  assert.equal((await approve(r, rd.id)).state, "done");
  assert.deepEqual([await PLATFORM(r), await owed(r.sub)], [0, -204]);
  await checkLedger(assert, c.orderId, r.orderId);
});

test("a protection refund waits until somebody has set who covers a shortfall", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  await policy({ "protection.shortfallPayer": null });
  await assert.rejects(preview(c, d.id), code("policy_not_configured"));
  await assert.rejects(approve(c, d.id, { seen: { refundCents: 5000, pays: null } }), code("policy_not_configured"));
  assert.equal(s.made("createRefund").length, 0);
});

test("we never cover more than was approved, even when Stripe can't take the money back", { skip }, async () => {
  const c = await everything({ before: (o) => pay(s, o.sub) });
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  assert.deepEqual([seen.pays.takeBackCents, seen.pays.platformCents], [5046, 204]);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw refusal("balance_insufficient"); };
  assert.equal((await approve(c, d.id, { seen })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub)], [204, -5046]);
  assert.equal(await overspent(c), 1);
  await refundedOnce(c, 6000);
});

test("when we carry the card fee, it's a processing cost and not a shortfall", { skip }, async () => {
  const c = await everything();
  const d = await recommend(c);
  const p = await preview(c, d.id, true);
  assert.deepEqual([p.pays.costCents, p.pays.platformCents, p.refund.ourCardFeeCents], [5046, 0, 204]);
  assert.equal((await approve(c, d.id, { waiverReason: "We listed it wrong", seen: p })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub)], [0, 0]);
  await checkLedger(assert, c.orderId);
});

test("with a bank dispute open there's no refund, before or after the recommendation", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: c.sub, reason: "CHARGEBACK", refId: "dp_1", note: "Test", by: "system", now: new Date() }));
  await assert.rejects(preview(c, d.id), code("chargeback_open"));
  await assert.rejects(approve(c, d.id, { seen }), code("chargeback_open"));
  await assert.rejects(recommend(c), code("chargeback_open"));
  assert.equal(s.made("createRefund").length, 0);
  // Saying no is still possible, and the dispute's own hold stays.
  const none = await recommend(c, { outcome: "NO_REFUND" });
  assert.equal((await approve(c, none.id)).state, "done");
  assert.deepEqual(await activeHolds(c.sub), ["CHARGEBACK"]);
});

test("an admin on either side of the case can't recommend, approve or finish", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  await db.sellerMember.create({ data: { sellerId: c.seller.id, userId: other.id, role: "STAFF" } });
  await assert.rejects(recommend(c, {}, other), code("own_case"));
  await assert.rejects(preview(c, d.id, false, other), code("own_case"));
  await assert.rejects(approve(c, d.id, { who: other, seen }), code("own_case"));
  await assert.rejects(recommend(c, {}, c.owner), code("own_case"));
  await assert.rejects(recommend(c, {}, c.who), code("own_case"));
  await approve(c, d.id, { seen });
  await assert.rejects(lib.finishDecision({ caseId: c.caseId, decisionId: d.id, by: byOf(other) }, gw), code("own_case"));
});

test("a return is refunded after it's back, or with a reason that only admins see", { skip }, async () => {
  const c = await dispute({ kind: "RETURN", answer: "APPROVE_RETURN" });
  await assert.rejects(recommend(c), code("return_not_received"));
  const early = await recommend(c, { overrideReason: "The seller has closed their workshop" });
  assert.equal((await approve(c, early.id)).state, "done");
  assert.ok(!JSON.stringify(await views.loadCase(c.caseId, { side: "SELLER", userId: c.owner.id })).includes("workshop"));
  assert.ok(JSON.stringify(await views.loadAdminCase(c.caseId, superAdmin)).includes("workshop"));
  const back = await dispute({ kind: "RETURN", answer: "APPROVE_RETURN" });
  await db.marketCase.update({ where: { id: back.caseId }, data: { status: "RETURN_RECEIVED", returnReceivedAt: new Date() } });
  const d = await recommend(back, { overrideReason: "Not needed any more" });
  assert.equal((await get(back.caseId)).decisions[0].returnOverrideReason, null, "it wasn't an override");
  assert.equal((await approve(back, d.id)).state, "done");
});

test("saying no, or asking for a replacement, refunds nothing, tells both sides and lifts the hold", { skip }, async () => {
  for (const outcome of ["NO_REFUND", "REPLACEMENT"]) {
    const c = await dispute();
    const d = await recommend(c, { outcome });
    assert.equal((await approve(c, d.id)).state, "done");
    const now = await get(c.caseId);
    assert.deepEqual([now.status, now.outcome, now.resolvedCents, now.marketRefundId], ["RESOLVED", outcome, 0, null]);
    assert.deepEqual(await activeHolds(c.sub), []);
    assert.equal((await audits(c.caseId, "market.case.declined"))[0].metadata.outcome, outcome);
    assert.equal(await db.notification.count({ where: { userId: { in: [c.buyerId, c.owner.id] }, link: { contains: c.caseId }, title: { in: ["Your case is settled", "We decided a case"] } } }), 2);
  }
  assert.equal(s.made("createRefund").length, 0);
});

test("a seller's offer fills in the form and moves nothing, and odd amounts balance to the cent", { skip }, async () => {
  const c = await dispute({ answer: null });
  await quiet(() => cases.sellerRespond({ caseId: c.caseId, sellerId: c.seller.id, userId: c.owner.id, action: "OFFER_PARTIAL", cents: 3333, by: byOf(c.owner) }));
  assert.deepEqual((await views.loadAdminCase(c.caseId, plainAdmin)).decide.suggestion, { outcome: "REFUND_PARTIAL", cents: 3333 });
  assert.equal(s.made("createRefund").length, 0);
  const first = await recommend(c, { outcome: "REFUND_PARTIAL", cents: 4999 });
  const second = await recommend(c, { outcome: "REFUND_PARTIAL", cents: 3333 });
  await assert.rejects(preview(c, first.id), code("not_waiting"));
  assert.equal((await approve(c, second.id)).state, "done");
  await refundedOnce(c, 3333);
  assert.equal((await get(c.caseId)).outcome, "REFUND_PARTIAL");
});

test("a case never reaches another seller's part, and a smaller remainder needs a new recommendation", { skip }, async () => {
  await policy({ "protection.claimCap": "order_amount_paid" });
  const c = await dispute({ shops: [await shop(), await shop()], ask: 6000 });
  // Opening a case doesn't allow this much any more. Deciding one has its own limit.
  await db.marketCase.update({ where: { id: c.caseId }, data: { requestedCents: 12_000 } });
  assert.equal((await views.loadAdminCase(c.caseId, plainAdmin)).decide.fullCents, 6000);
  const theirs = await owed(c.subs[1].id);
  const d = await recommend(c);
  await giveBack(s, c, { lines: [{ lineId: c.line.id, cents: 1000 }] });
  await assert.rejects(preview(c, d.id), code("amount_changed"));
  const again = await recommend(c);
  assert.equal((await approve(c, again.id)).state, "done");
  assert.equal(await owed(c.subs[1].id), theirs, "the other seller still has all of theirs");
  await checkLedger(assert, c.orderId);
});

test("it's too early while the seller has time, and too late once the case is closed", { skip }, async () => {
  const c = await dispute({ answer: null });
  await assert.rejects(recommend(c), code("too_early"));
  await db.marketCase.update({ where: { id: c.caseId }, data: { sellerDueAt: new Date(Date.now() - 1) } });
  const d = await recommend(c);
  await quiet(() => cases.buyerAct({ caseId: c.caseId, buyerId: c.buyerId, action: "ESCALATE", by: byOf(c.who) }));
  await quiet(() => cases.buyerAct({ caseId: c.caseId, buyerId: c.buyerId, action: "WITHDRAW", by: byOf(c.who) }));
  await assert.rejects(preview(c, d.id), code("case_closed"));
  await assert.rejects(recommend(c), code("case_closed"));
});

test("decisions can't be rewritten or removed", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  const change = (data) => db.marketCaseDecision.update({ where: { id: d.id }, data });
  for (const data of [{ amountCents: 1 }, { outcome: "NO_REFUND" }, { reason: "Another one" }, { refundNonce: "x" }, { recommendedBy: "x" }, { executedAt: new Date() }, { failure: "x" }, { approvedAt: new Date() }]) await assert.rejects(change(data), undefined, JSON.stringify(data));
  await assert.rejects(db.marketCaseDecision.delete({ where: { id: d.id } }));
  await assert.rejects(db.$executeRawUnsafe('TRUNCATE "MarketCaseDecision"'));
  await approve(c, d.id);
  for (const data of [{ approvedBy: "x" }, { approvedPlatformCents: 9 }, { waiverReason: "x" }, { executedAt: null }, { executedAt: new Date(0) }]) await assert.rejects(change(data), undefined, JSON.stringify(data));
});

test("notes reach admins and nobody else, and the queue shows what needs us", { skip }, async () => {
  const c = await dispute();
  assert.equal((await api("admin/market/cases/[id]/notes", { as: plainAdmin, id: c.caseId, body: { body: "Seen this seller before" } })).code, 201);
  const seen = JSON.stringify(await views.loadAdminCase(c.caseId, plainAdmin));
  assert.ok(seen.includes("Seen this seller before"));
  for (const who of [{ side: "BUYER", userId: c.buyerId }, { side: "SELLER", userId: c.owner.id }]) assert.ok(!JSON.stringify(await views.loadCase(c.caseId, who)).includes("Seen this seller"));
  assert.ok(!JSON.stringify(await audits(c.caseId)).includes("Seen this seller"));
  const queue = (over = {}) => views.loadAdminCases({ view: "waiting", status: null, deadline: null, page: 1, ...over });
  const has = async (over) => (await queue(over)).cases.some((x) => x.id === c.caseId);
  assert.equal(await has(), false, "a declined case waits for the buyer");
  assert.equal(await has({ view: "open" }), true);
  await recommend(c);
  assert.equal(await has(), true);
  assert.equal((await queue()).waitingCount, await db.marketCase.count({ where: views.needsAdmin(new Date()) }));
  const counts = await api("admin/nav-counts", { as: plainAdmin, method: "GET" });
  assert.equal(counts.body.counts["/admin/market/cases"], (await queue()).waitingCount);
  const late = await dispute({ answer: null });
  assert.equal((await queue({ view: "open", deadline: "soon" })).cases.some((x) => x.id === late.caseId), false);
  await db.marketCase.update({ where: { id: late.caseId }, data: { sellerDueAt: new Date(Date.now() - 1000) } });
  for (const over of [{}, { view: "open", deadline: "overdue" }, { view: "all", status: "OPEN" }]) assert.ok((await queue(over)).cases.some((x) => x.id === late.caseId), JSON.stringify(over));
});

test("the decision panel shows a Super Admin the button and an admin why there isn't one", { skip }, async () => {
  const c = await dispute();
  await recommend(c);
  const { CaseDecisions } = loadServer("src/components/admin/market/CaseDecisions.tsx", base);
  const html = async (who, isSuper) => renderToStaticMarkup(React.createElement(CaseDecisions, { c: JSON.parse(JSON.stringify(await views.loadAdminCase(c.caseId, who))), url: "/x", isSuper, reload() {} }));
  assert.match(await html(superAdmin, true), /See who pays/);
  const plain = await html(plainAdmin, false);
  assert.match(plain, /A Super Admin has to approve this/);
  assert.doesNotMatch(plain, /See who pays/);
  assert.doesNotMatch(plain, /escrow|\u2014/i);
});

// ---- SP-M5c fixes ----

const LIVE = (r) => !["failed", "canceled"].includes(r.status);
const atStripe = async (c) => (await s.gw.listRefunds({ paymentIntentId: c.payment.stripePaymentIntentId, limit: 100 })).data;
/** The bank sends a refund back: Stripe calls it failed, and tells us. */
async function sendBack(c, row) {
  const key = "market.sim." + row.stripeRefundId;
  await s.store.set(key, JSON.stringify({ ...JSON.parse(await s.store.get(key)), status: "failed" }));
  assert.equal((await event(s, "refund.failed", { id: row.stripeRefundId, charge: c.payment.stripeChargeId, payment_intent: c.payment.stripePaymentIntentId, amount: row.amountCents, metadata: { marketRefundId: row.id } })).status, 200);
}
/** A refund that comes back while we're still taking the money from the seller, so the case never settled. `took`: Stripe did take it. */
async function cameBack({ took = false, input = {}, waiverReason = null, make = dispute, ...opts } = {}) {
  const c = await make({ before: (o) => pay(s, o.sub), ...opts });
  const d = await recommend(c, input);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === (took ? "after" : "before")) throw timeout(); };
  assert.equal((await approve(c, d.id, { waiverReason })).state, "finishing");
  await sendBack(c, (await refunds(c.orderId))[0]);
  s.fault = null;
  // The hourly run writes down that it failed, and a reversal this old isn't being asked for any more.
  await db.$executeRaw`UPDATE "MarketTransferReversal" SET "createdAt" = NOW() - INTERVAL '11 minutes' WHERE "status" = 'PENDING'`;
  await quiet(() => lib.resumeDecisions({}, gw));
  return c;
}
/** The buyer has the money once, our totals say so once, and the seller paid for it once. */
async function paidOnceAfterAll(c, cents) {
  assert.deepEqual((await atStripe(c)).filter(LIVE).map((r) => r.amountCents), [cents]);
  assert.equal(await account(c.orderId, "REFUND_CLEARING"), -cents);
  assert.equal((await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId } })).refundedCents, cents);
  for (const r of await atStripe(c)) {
    const { _sum } = await db.marketLedgerEntry.aggregate({ where: { stripeRef: r.id }, _sum: { amountCents: true } });
    assert.equal(_sum.amountCents ?? 0, LIVE(r) ? -cents : 0, "the ledger has what Stripe has for each refund");
  }
  await checkLedger(assert, c.orderId);
}

test("an admin who is the buyer or on the shop's team can't open the case or add a note", { skip }, async () => {
  const c = await dispute();
  await lib.addNote({ caseId: c.caseId, body: "Seen this seller before", by: byOf(plainAdmin) });
  const buyer = await db.user.update({ where: { id: c.buyerId }, data: { adminRole: "ADMIN" } });
  const staff = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "ADMIN" } });
  await db.sellerMember.create({ data: { sellerId: c.seller.id, userId: staff.id, role: "STAFF" } });
  const owner = await db.user.update({ where: { id: c.owner.id }, data: { adminRole: "SUPER_ADMIN" } });
  for (const as of [buyer, staff, owner]) {
    const seen = await api("admin/market/cases/[id]/index", { as, id: c.caseId, method: "GET" });
    assert.deepEqual([seen.code, seen.body.code], [403, "own_case"]);
    assert.ok(!JSON.stringify(seen.body).includes("Seen this seller"));
    await assert.rejects(views.loadAdminCase(c.caseId, as), code("own_case"));
    const note = await api("admin/market/cases/[id]/notes", { as, id: c.caseId, body: { body: "Nothing wrong here" } });
    assert.deepEqual([note.code, note.body.code], [403, "own_case"]);
  }
  assert.equal((await get(c.caseId)).messages.filter((m) => m.adminOnly).length, 1);
  assert.equal((await api("admin/market/cases/[id]/index", { as: plainAdmin, id: c.caseId, method: "GET" })).code, 200);
});

test("an older debt on the same part comes out of the next payout first, so we cover the rest", { skip }, async () => {
  const c = await everything({ before: async (o) => { await pay(s, o.sub); await oldDebt(o, 1000); } });
  const next = await sold(s, { shops: c.sellers });
  await oldDebt(next, 5046 - 1100);
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.pays.takeBackCents, p.pays.nextPayoutCents, p.pays.platformCents], [5046, 100, 104]);
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub), await owed(next.sub), await overspent(c)], [104, -1100, 1100, 0]);
  await checkLedger(assert, c.orderId);
});

test("the same debt is counted when the refund is finished, not only on the screen", { skip }, async () => {
  const c = await everything({ before: async (o) => { await pay(s, o.sub); await oldDebt(o, 1000); } });
  const next = await sold(s, { shops: c.sellers });
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  assert.equal(seen.pays.platformCents, 0);
  const { createRefund } = s.gw;
  // Most of the next payout goes to something else while Stripe is being asked.
  s.gw.createRefund = async (i) => { await oldDebt(next, 5046 - 1100); return createRefund(i); };
  assert.equal((await approve(c, d.id, { seen })).state, "done");
  assert.deepEqual([await PLATFORM(c), await overspent(c)], [0, 1], "104 is missing, nobody approved it, and an admin is told");
});

test("two cases on one part share the seller's next payout, and each lifts only its own hold", { skip }, async () => {
  const sh = [await shop()];
  const o = await sold(s, { shops: sh, items: [[{ shipping: 0 }, 1], [{ shipping: 0 }, 1]] });
  const buyerId = (await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } })).buyerId;
  await pay(s, o.sub);
  const open = [];
  for (const l of await db.marketOrderLine.findMany({ where: { subOrderId: o.sub }, orderBy: { id: "asc" } })) {
    const { id } = await quiet(() => cases.openCase({ buyerId, by: byOf({ id: buyerId }), input: { lineId: l.id, kind: "NOT_AS_DESCRIBED", quantity: 1, statement: "The lid was cracked right across" } }));
    await quiet(() => cases.sellerRespond({ caseId: id, sellerId: o.seller.id, userId: o.owner.id, action: "DECLINE", note: "We don't think so", by: byOf(o.owner) }));
    open.push({ ...o, buyerId, caseId: id });
  }
  const next = await sold(s, { shops: sh });
  assert.equal(await owed(next.sub), 5046);
  assert.deepEqual(await activeHolds(o.sub), ["CASE", "CASE"]);
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw refusal("balance_insufficient"); };
  const [first, second] = open;
  assert.equal((await approve(first, (await recommend(first)).id)).state, "done");
  assert.equal(await owed(o.sub), -4250);
  const left = await db.marketPayoutHold.findMany({ where: { subOrderId: o.sub, releasedAt: null } });
  assert.deepEqual(left.map((h) => [h.reason, h.refId]), [["CASE", second.caseId]], "the other case keeps its hold");
  // The seller has emptied their Stripe account, so nothing can be taken back for the second one.
  await db.$executeRaw`UPDATE "MarketTransfer" SET "reversedCents" = "amountCents" WHERE "subOrderId" = ${o.sub}`;
  const d = await recommend(second);
  const p = await preview(second, d.id);
  assert.deepEqual([p.pays.costCents, p.pays.nextPayoutCents, p.pays.platformCents], [4250, 5046 - 4250, 4250 - (5046 - 4250)]);
  assert.equal((await approve(second, d.id, { seen: p })).state, "done");
  assert.equal(await owed(o.sub), -5046, "the seller owes what we still hold for them, and no more");
  assert.deepEqual(await activeHolds(o.sub), []);
});

test("a refund that comes back before the case settles is sent again, once, and the seller pays once", { skip }, async () => {
  const c = await cameBack();
  let v = await views.loadAdminCase(c.caseId, superAdmin);
  assert.deepEqual([v.status, v.decisions[0].state, v.cameBack, v.decide.sendAgain, v.decide.problem], ["SELLER_RESPONDED", "failed", { when: "unpaid", refundCents: 5000 }, { outcome: "REFUND_FULL", cents: 5000 }, null]);
  for (const outcome of ["NO_REFUND", "REPLACEMENT"]) await assert.rejects(recommend(c, { outcome }), code("buyer_unpaid"));
  await assert.rejects(recommend(c, { outcome: "REFUND_PARTIAL", cents: 100 }), code("send_again_first"));
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.refundCents, p.pays.costCents, p.pays.takeBackCents, p.pays.platformCents, p.refund.feeCents], [5000, 4250, 4250, 0, 0]);
  const both = await Promise.allSettled([approve(c, d.id, { seen: p }), approve(c, d.id, { seen: p, who: other })]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1);
  await paidOnceAfterAll(c, 5000);
  const now = await get(c.caseId);
  assert.deepEqual([now.status, now.outcome, now.resolvedCents, now.marketRefundId], ["RESOLVED", "REFUND_FULL", 5000, (await refunds(c.orderId))[1].id]);
  assert.equal(await owed(c.sub), 0);
  v = await views.loadAdminCase(c.caseId, superAdmin);
  assert.equal(v.cameBack, null);
  assert.equal((await db.marketOrderLine.findUniqueOrThrow({ where: { id: c.line.id } })).refundedCents, 5000);
});

test("what Stripe took from the seller the first time isn't taken again", { skip }, async () => {
  const c = await cameBack({ took: true });
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.pays.costCents, p.pays.takeBackCents], [0, 0]);
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  assert.deepEqual((await reversals(c.sub)).map((r) => [r.status, r.amountCents]), [["SENT", 4250]]);
  await paidOnceAfterAll(c, 5000);
});

test("an older debt isn't collected along with a refund that's sent again", { skip }, async () => {
  const c = await cameBack({ took: true, before: async (o) => { await pay(s, o.sub); await oldDebt(o, 500); } });
  assert.equal((await approve(c, (await recommend(c)).id)).state, "done");
  assert.deepEqual([(await reversals(c.sub)).length, await owed(c.sub)], [1, -500]);
});

test("our share of a refund that's sent again is covered once", { skip }, async () => {
  const c = await cameBack({ make: everything });
  const d = await recommend(c);
  const p = await preview(c, d.id);
  assert.deepEqual([p.pays.costCents, p.pays.takeBackCents, p.pays.platformCents], [5250, 5046, 204]);
  assert.equal((await approve(c, d.id, { seen: p })).state, "done");
  assert.deepEqual([await PLATFORM(c), await owed(c.sub)], [204, 0]);
  await paidOnceAfterAll(c, 6000);
});

test("a card fee we already took over isn't waived twice", { skip }, async () => {
  const c = await cameBack({ make: everything, waiverReason: "We listed it wrong" });
  const fee = await account(c.orderId, "PROCESSING_EXPENSE");
  const d = await recommend(c);
  const p = await preview(c, d.id, true);
  assert.deepEqual([p.refund.ourCardFeeCents, p.pays.costCents], [0, 5046]);
  assert.equal((await approve(c, d.id, { seen: p, waiverReason: "We listed it wrong" })).state, "done");
  assert.deepEqual([await account(c.orderId, "PROCESSING_EXPENSE"), await owed(c.sub), await PLATFORM(c)], [fee, 0, 0]);
  await paidOnceAfterAll(c, 6000);
});

test("a refund that's sent again can be refused, or come back again, and the totals stay right", { skip }, async () => {
  const c = await cameBack({ input: { outcome: "REFUND_PARTIAL", cents: 3000 } });
  await assert.rejects(recommend(c), code("send_again_first"));
  const again = () => recommend(c, { outcome: "REFUND_PARTIAL", cents: null });
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw refusal("charge_expired_for_capture"); };
  assert.equal((await approve(c, (await again()).id)).state, "failed");
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  assert.equal((await db.marketPayment.findFirstOrThrow({ where: { orderId: c.orderId } })).refundedCents, 3000);
  assert.equal((await approve(c, (await again()).id)).state, "finishing");
  await sendBack(c, (await refunds(c.orderId))[2]);
  s.fault = null;
  await db.$executeRaw`UPDATE "MarketTransferReversal" SET "createdAt" = NOW() - INTERVAL '11 minutes' WHERE "status" = 'PENDING'`;
  await quiet(() => lib.resumeDecisions({}, gw));
  assert.equal((await approve(c, (await again()).id)).state, "done");
  await paidOnceAfterAll(c, 3000);
  assert.equal((await get(c.caseId)).outcome, "REFUND_PARTIAL");
});

test("a second try that went through after all is found before a third one is sent", { skip }, async () => {
  const c = await cameBack();
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw refusal("odd"); };
  assert.equal((await approve(c, (await recommend(c)).id)).state, "failed");
  s.fault = null;
  const third = await recommend(c);
  const made = s.made("createRefund").length;
  await assert.rejects(approve(c, third.id, { seen: { refundCents: 5000, pays: null } }), (e) => ["case_closed", "refunded_already", "amount_changed"].includes(e.code));
  assert.equal(s.made("createRefund").length, made);
  await paidOnceAfterAll(c, 5000);
  assert.equal((await get(c.caseId)).status, "RESOLVED");
});

test("a refund somebody made in Stripe stops us from sending it again, on the screen and at the last moment", { skip }, async () => {
  const c = await cameBack();
  const d = await recommend(c);
  const seen = await preview(c, d.id);
  const outside = () => s.gw.createRefund({ paymentIntentId: c.payment.stripePaymentIntentId, amountCents: 1000, metadata: {}, idempotencyKey: "mkt-refund-dash" + rnd() });
  const { listRefunds } = s.gw;
  let looks = 0;
  s.gw.listRefunds = async (i) => { if (++looks === 2) await outside(); return listRefunds(i); };
  assert.equal((await approve(c, d.id, { seen })).state, "failed");
  s.gw.listRefunds = listRefunds;
  assert.deepEqual((await atStripe(c)).filter(LIVE).map((r) => r.amountCents), [1000]);
  await assert.rejects(preview(c, (await recommend(c)).id), code("paid_another_way"));
  assert.equal(await account(c.orderId, "REFUND_CLEARING"), -5000);
});

test("a Super Admin can close the case as refunded once the buyer has their money, with a reason", { skip }, async () => {
  const c = await cameBack();
  site.gw = s.gw;
  const close = (as, reason = "Paid by bank transfer on Monday") => api("admin/market/cases/[id]/approve", { as, id: c.caseId, body: { action: "close_refunded", reason } });
  assert.equal((await close(plainAdmin)).code, 403);
  assert.equal((await close(superAdmin, "  ")).body.code, "reason_needed");
  await db.sellerMember.create({ data: { sellerId: c.seller.id, userId: other.id, role: "STAFF" } });
  assert.equal((await close(other)).body.code, "own_case");
  const made = s.made("createRefund").length;
  const both = await Promise.all([close(superAdmin), close(superAdmin)]);
  assert.equal(both.filter((r) => r.code === 200).length, 1, JSON.stringify(both.map((r) => r.body)));
  assert.equal(s.made("createRefund").length, made, "it sends nothing");
  const now = await get(c.caseId);
  assert.deepEqual([now.status, now.outcome, now.resolvedCents, now.resolvedBy], ["RESOLVED", "REFUND_FULL", 5000, superAdmin.id]);
  assert.deepEqual(await activeHolds(c.sub), ["SELLER_REVIEW"]);
  const [trail] = await audits(c.caseId, "market.case.refunded");
  const why = await db.marketCaseMessage.findUniqueOrThrow({ where: { id: trail.metadata.messageId } });
  assert.deepEqual([trail.metadata.closedByHand, why.adminOnly, why.body], [true, true, "Closed as refunded by hand. Paid by bank transfer on Monday"]);
  assert.ok(!JSON.stringify(trail.metadata).includes("bank transfer"), "what they typed is on the case, not in the audit log");
  for (const who of [{ side: "BUYER", userId: c.buyerId }, { side: "SELLER", userId: c.owner.id }]) assert.ok(!JSON.stringify(await views.loadCase(c.caseId, who)).includes("bank transfer"));
  const v = await views.loadAdminCase(c.caseId, superAdmin);
  assert.ok(JSON.stringify(v.messages).includes("bank transfer"));
  assert.equal(v.cameBack, null, "it's sorted out");
  await assert.rejects(recommend(c), code("case_closed"));
});

test("a case can't be closed by hand unless its refund came back, or while it's being sent again", { skip }, async () => {
  const close = (c) => quiet(() => lib.closeAsRefunded({ caseId: c.caseId, reason: "Paid by bank transfer", by: by() }, gw));
  await assert.rejects(close(await dispute()), code("nothing_came_back"));
  const c = await cameBack();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw timeout(); };
  assert.equal((await approve(c, d.id)).state, "waiting");
  s.fault = null;
  await assert.rejects(close(c), code("nothing_came_back"));
  await quiet(() => lib.resumeDecisions({}, gw));
  await paidOnceAfterAll(c, 5000);
  assert.equal((await get(c.caseId)).status, "RESOLVED");
  const cut = await cameBack();
  const cd = await recommend(cut);
  await db.marketCaseDecision.update({ where: { id: cd.id }, data: { approvedBy: superAdmin.id, approvedAt: new Date(), approvedRefundCents: 5000, approvedPlatformCents: 0, shortfallPayer: "seller_then_platform" } });
  await assert.rejects(close(cut), code("already_running"));
  await quiet(() => lib.finishDecision({ caseId: cut.caseId, decisionId: cd.id, by: by(), now: new Date(Date.now() + 121_000) }, gw));
  await paidOnceAfterAll(cut, 5000);
});

test("a Super Admin on one side of the case changes nothing, not even an earlier refund", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw refusal("odd"); };
  await approve(c, d.id);
  s.fault = null;
  const again = await recommend(c);
  await db.sellerMember.create({ data: { sellerId: c.seller.id, userId: other.id, role: "STAFF" } });
  const seen = { refundCents: 5000, pays: null };
  await assert.rejects(approve(c, again.id, { who: other, seen }), code("own_case"));
  await assert.rejects(approve(c, d.id, { seen }), code("not_waiting"));
  assert.equal((await get(c.caseId)).status, "SELLER_RESPONDED");
  assert.equal((await refunds(c.orderId))[0].status, "FAILED");
});

test("closing by hand is refused to somebody on one side before anything is looked up or saved", { skip }, async () => {
  const c = await cameBack();
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw refusal("odd"); };
  assert.equal((await approve(c, (await recommend(c)).id)).state, "failed");
  s.fault = null;
  const close = (who) => quiet(() => lib.closeAsRefunded({ caseId: c.caseId, reason: "Paid by bank transfer", by: byOf(who) }, gw));
  await assert.rejects(close(c.owner), code("own_case"));
  assert.equal((await refunds(c.orderId))[1].status, "FAILED");
  // For anybody else the second try is found, and the case settles with that one.
  await assert.rejects(close(superAdmin), code("case_closed"));
  assert.equal((await get(c.caseId)).marketRefundId, (await refunds(c.orderId))[1].id);
  await paidOnceAfterAll(c, 5000);
});

test("the card fee has to be the one that was on the screen", { skip }, async () => {
  const c = await dispute();
  const d = await recommend(c);
  await assert.rejects(approve(c, d.id, { seen: await preview(c, d.id), waiverReason: "Our own mistake" }), code("decision_changed"));
  await assert.rejects(approve(c, d.id, { seen: await preview(c, d.id, true) }), code("decision_changed"));
  assert.equal(s.made("createRefund").length, 0);
  site.gw = s.gw;
  const body = { action: "confirm", decisionId: d.id, waiverReason: null, expectedCents: 5000, expectedPlatformCents: 0 };
  assert.equal((await api("admin/market/cases/[id]/approve", { as: superAdmin, id: c.caseId, body })).code, 400, "it has to be sent");
  assert.equal((await approve(c, d.id, { seen: await preview(c, d.id, true), waiverReason: "Our own mistake" })).state, "done");
});

test("the hourly run completes an approved refund that was saved but never reached Stripe", { skip }, async () => {
  const c = await dispute();
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "before") throw timeout(); };
  assert.equal((await approve(c, (await recommend(c)).id)).state, "waiting");
  assert.equal((await atStripe(c)).length, 0);
  s.fault = null;
  assert.deepEqual(await quiet(() => lib.resumeDecisions({}, gw)), { settled: 1, failed: 0 });
  await refundedOnce(c, 5000);
});

test("a case doesn't settle while its refund still has something to finish", { skip }, async () => {
  const c = await dispute({ before: (o) => pay(s, o.sub) });
  s.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw refusal("odd"); };
  assert.equal((await approve(c, (await recommend(c)).id)).state, "failed");
  const again = await recommend(c);
  // It's found now, but Stripe doesn't answer about the seller's money.
  s.fault = ({ name, when }) => { if (name === "createTransferReversal" && when === "before") throw timeout(); };
  await assert.rejects(approve(c, again.id, { seen: { refundCents: 5000, pays: null } }), code("refunded_already"));
  assert.equal((await refunds(c.orderId))[0].settledAt, null);
  assert.deepEqual([(await get(c.caseId)).status, await activeHolds(c.sub)], ["SELLER_RESPONDED", ["CASE"]]);
  s.fault = null;
  await quiet(() => lib.resumeDecisions({}, gw));
  assert.equal((await get(c.caseId)).status, "RESOLVED");
  await refundedOnce(c, 5000);
});

test("a refund that comes back after the case settled opens it again, or is only on the admin page when the buyer has another case", { skip }, async () => {
  const c = await dispute();
  await approve(c, (await recommend(c)).id);
  const buyers = async () => JSON.stringify(await views.loadCase(c.caseId, { side: "BUYER", userId: c.buyerId }));
  // The buyer opened another one for the same item in the meantime.
  const { decisions: _d, messages: _m, id: _i, marketRefundId: _r, ...row } = await get(c.caseId);
  const other = await db.marketCase.create({ data: { ...row, status: "WITHDRAWN", outcome: null, resolvedCents: null, resolvedBy: null, resolvedAt: null } });
  await db.marketCase.update({ where: { id: other.id }, data: { status: "OPEN" } });
  const before = await buyers();
  const { CameBack, CaseDecisions } = loadServer("src/components/admin/market/CaseDecisions.tsx", base);
  const html = async (el, id = c.caseId) => renderToStaticMarkup(React.createElement(el, { c: JSON.parse(JSON.stringify(await views.loadAdminCase(id, superAdmin))), url: "/x", isSuper: true, reload() {} }));
  assert.equal(await html(CameBack), "");
  await sendBack(c, (await refunds(c.orderId))[0]);
  assert.equal(await buyers(), before);
  const banner = await html(CameBack);
  assert.match(banner, /didn&#x27;t reach the buyer/);
  assert.ok(banner.includes("/admin/market/orders/" + c.orderId));
  assert.doesNotMatch(await html(CaseDecisions), /Close as refunded/);
  await db.marketCase.update({ where: { id: other.id }, data: { status: "WITHDRAWN" } });
  const again = await dispute();
  await approve(again, (await recommend(again)).id);
  await sendBack(again, (await refunds(again.orderId))[0]);
  const reopened = (await html(CameBack, again.caseId)) + (await html(CaseDecisions, again.caseId));
  assert.match(reopened, /still hasn&#x27;t been paid/);
  assert.match(reopened, /Close as refunded/);
  const seen = await views.loadCase(again.caseId, { side: "BUYER", userId: again.buyerId });
  assert.deepEqual([seen.status, seen.resolution], ["ESCALATED", null]);
  assert.equal((await quiet(() => lib.closeAsRefunded({ caseId: again.caseId, reason: "Paid by bank transfer", by: by() }, gw))).state, "done");
  assert.deepEqual([(await get(again.caseId)).status, await html(CameBack, again.caseId)], ["RESOLVED", ""]);
  const open = await cameBack();
  const page = (await html(CameBack, open.caseId)) + (await html(CaseDecisions, open.caseId));
  assert.match(page, /still hasn&#x27;t been paid/);
  assert.match(page, /Close as refunded/);
  assert.doesNotMatch(page, /The buyer gets nothing back/);
  assert.doesNotMatch(banner + page, /escrow|\u2014/i);
});
