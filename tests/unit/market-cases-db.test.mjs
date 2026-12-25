// Buyer cases (SP-M5b) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
// `db push` leaves out the trigger and the partial index, so this file adds them from the migration.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, base as moneyBase, db, deliver, event, giveBack, holds, paid, plainAdmin, prepare, quiet, rnd, shop, sim, skip, sold, stripe, user } from "./_market-money.mjs";

const HOUR = 3_600_000;
const POLICY = { "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "line_amount_paid" };
const SQL = fs.readFileSync(new URL("../../prisma/migrations/20270116_market_m5b_cases/migration.sql", import.meta.url), "utf8");
const TELLTALE = "The lid was cracked right across";
const ADDRESS = "12 Hidden Lane";
const site = { on: true, env: null, session: null };
let base, cases, views, s;

before(async () => {
  await prepare();
  if (skip) return;
  // The real rate limit. The switch and the environment are ours to flip.
  const { "@/lib/rate-limit": _fake, ...rest } = moneyBase;
  base = {
    ...rest,
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "@/lib/market/flags": { isMarketEnabled: async () => site.on, marketEnv: () => ({ vercelEnv: site.env, prodUnlock: null }), getMarketFlags: async () => ({ enabled: site.on, stripeMode: "simulated" }) },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, push() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
  };
  cases = loadServer("src/lib/market/cases.ts", base);
  // Cases an earlier run left open would be swept up in this one.
  await db.marketCase.updateMany({ where: { status: "OPEN" }, data: { status: "WITHDRAWN" } });
  views = loadServer("src/lib/market/case-views.ts", base);
  if (!(await db.$queryRaw`SELECT 1 AS x FROM pg_indexes WHERE indexname = 'MarketCase_one_unresolved_per_line'`).length) await db.$executeRawUnsafe(SQL.match(/CREATE UNIQUE INDEX "MarketCase_one_unresolved_per_line"[^;]+;/)[0]);
  if (!(await db.$queryRaw`SELECT 1 AS x FROM pg_trigger WHERE tgname = 'MarketCaseMessage_append_only'`).length) {
    await db.$executeRawUnsafe(SQL.match(/CREATE FUNCTION[\s\S]+?\$\$;/)[0]);
    for (const t of SQL.match(/CREATE TRIGGER[^;]+;/g)) await db.$executeRawUnsafe(t);
  }
});
const clean = async () => {
  await db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } });
  await db.marketDocument.updateMany({ where: { kind: "BUYER_PROTECTION" }, data: { status: "RETIRED" } });
};
beforeEach(async () => {
  if (skip) return;
  Object.assign(site, { on: true, env: null, session: null });
  await clean();
  await policy();
  s = stripe();
});
after(async () => { if (!skip) await clean(); await disconnect(); });

const policy = async (over = {}) => { for (const [k, value] of Object.entries({ ...POLICY, ...over })) { const key = "market.policy." + k; if (value === null) await db.setting.deleteMany({ where: { key } }); else await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } }); } };
const as = (u) => ({ id: u.id, email: u.email, adminRole: u.adminRole ?? "NONE" });
const by = (u) => ({ actor: as(u), ip: "1.2.3.4" });
const code = (want) => (err) => { assert.equal(err.code, want, err.message); return true; };
const linesOf = (sub) => db.marketOrderLine.findMany({ where: { subOrderId: sub }, orderBy: { id: "asc" } });
const activeHolds = (sub) => db.marketPayoutHold.findMany({ where: { subOrderId: sub, releasedAt: null }, orderBy: { id: "asc" } });
const get = (id) => db.marketCase.findUniqueOrThrow({ where: { id }, include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
/** A delivered order for a buyer of its own, so the five-a-day limit never leaks between tests. */
const order = async (opts = {}) => { const who = await user(); const o = await sold(s, { who, ...opts }); return { ...o, who, line: (await linesOf(o.sub))[0] }; };
const open = (o, over = {}, now) => { const { who = o.who, ...input } = over; return quiet(() => cases.openCase({ buyerId: who.id, by: by(who), now, input: { lineId: o.line.id, kind: "NOT_AS_DESCRIBED", quantity: 1, statement: TELLTALE, ...input } })); };
const member = async (o, role) => { const u = await user(); await db.sellerMember.create({ data: { sellerId: o.seller.id, userId: u.id, role } }); return u; };
const answer = (o, id, action, over = {}) => quiet(() => cases.sellerRespond({ caseId: id, sellerId: o.seller.id, userId: o.owner.id, action, by: by(o.owner), ...over }));
const act = (o, id, action, over = {}) => quiet(() => cases.buyerAct({ caseId: id, buyerId: o.who.id, action, by: by(o.who), ...over }));

async function call(route, u, { id, method = "POST", body = {}, query = {} } = {}) {
  site.session = u && as(u);
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, query: { ...query, ...(id ? { id } : {}) }, body, headers: {}, socket: {} }, res));
  return res;
}
async function page(path, u, { params = {}, query = {} } = {}) {
  site.session = u && as(u);
  const mod = loadServer("src/pages/" + path + ".tsx", base);
  const out = await mod.getServerSideProps({ req: {}, res: { setHeader() {} }, params, query: { ...query, ...params }, resolvedUrl: "/x" });
  return { ...out, html: out.props ? renderToStaticMarkup(React.createElement(mod.default, out.props)) : "" };
}

test("opening a case saves it with its hold, audit entry, history and notices, and holds nobody else's money", { skip }, async () => {
  const who = await user();
  const two = await sold(s, { who, shops: [await shop(), await shop()] });
  await db.marketOrder.update({ where: { id: two.orderId }, data: { shippingAddress: { name: "Pat", address: { line1: ADDRESS, city: "Carlisle" } } } });
  const o = { ...two, who, line: (await linesOf(two.sub))[0] };
  const now = new Date();
  mails.length = 0;
  const { id } = await open(o, {}, now);
  const c = await get(id);
  assert.deepEqual([c.status, c.subOrderId, c.sellerId, c.requestedCents, c.simulated, c.protectionDocumentId], ["OPEN", o.sub, o.seller.id, 5000, true, null]);
  assert.equal(c.sellerDueAt.getTime() - now.getTime(), 48 * HOUR);
  assert.deepEqual((await activeHolds(o.sub)).map((h) => [h.reason, h.refId]), [["CASE", id]]);
  assert.deepEqual(await activeHolds(two.subs[1].id), [], "the other seller is untouched");
  assert.deepEqual(c.messages.map((m) => m.authorRole), ["SYSTEM"]);
  const notes = await db.notification.findMany({ where: { link: { contains: id } } });
  assert.deepEqual(notes.map((n) => n.userId), [o.owner.id]);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, o.owner.email);
  assert.ok(mails[0].text.includes("/account/seller/cases/" + id));
  const trail = await db.auditLog.findMany({ where: { OR: [{ resourceId: id }, { resource: "MarketPayoutHold", metadata: { path: ["refId"], equals: id } }] } });
  assert.deepEqual(trail.map((t) => t.action).sort(), ["market.case.opened", "market.payout.hold_placed"]);
  const loose = JSON.stringify([mails, notes, trail]);
  assert.ok(!loose.includes(TELLTALE) && !loose.includes(ADDRESS), "what the buyer wrote and where they live stay on the site");
  assert.equal(await db.marketRefund.count({ where: { orderId: o.orderId } }), 0);
});

test("when the hold can't be placed there's no case either", { skip }, async () => {
  const o = await order();
  const name = "case_test_" + rnd();
  await db.$executeRawUnsafe(`ALTER TABLE "MarketPayoutHold" ADD CONSTRAINT "${name}" CHECK ("subOrderId" <> '${o.sub}') NOT VALID`);
  try { await assert.rejects(open(o)); } finally { await db.$executeRawUnsafe(`ALTER TABLE "MarketPayoutHold" DROP CONSTRAINT "${name}"`); }
  assert.equal(await db.marketCase.count({ where: { orderId: o.orderId } }), 0);
});

test("a case keeps the policy it was opened under", { skip }, async () => {
  const o = await order();
  const { id } = await open(o, { kind: "RETURN" });
  const before = await get(id);
  await policy({ "cases.sellerResponseHours": "1", "returns.windowDays": "1", "returns.shippingPayer": "buyer_always", "returns.restockingFeeBps": "2000" });
  const soon = new Date(Date.now() + 2 * HOUR);
  await assert.rejects(act(o, id, "ESCALATE", { now: soon }), code("too_early"));
  assert.equal((await cases.sweepCases({ now: soon })).due, 0);
  const later = await get(id);
  assert.deepEqual([later.policySnapshot, later.sellerDueAt], [before.policySnapshot, before.sellerDueAt]);
  assert.deepEqual([later.policySnapshot.sellerResponseHours, later.policySnapshot.windowDays, later.policySnapshot.returns], [48, 30, { shippingPayer: "seller_when_faulty", restockingFeeBps: 0 }]);
  assert.deepEqual((await views.loadCase(id, { side: "BUYER", userId: o.who.id })).returns, { shippingPayer: "seller_when_faulty", restockingFeeBps: 0 });
});

test("the windows are read from the real order", { skip }, async () => {
  const o = await order();
  const part = await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub }, include: { order: true } });
  const returnsEnd = part.deliveredAt.getTime() + 30 * DAY;
  await assert.rejects(open(o, { kind: "RETURN" }, new Date(returnsEnd + 1)), code("window_closed"));
  await assert.rejects(open(o, { kind: "RETURN" }, new Date(part.deliveredAt.getTime() - 1)), code("not_yet"));
  // 2 days of handling and 14 until automatic delivery, then 90 of protection.
  const protectionEnds = part.order.paidAt.getTime() + (2 + 14 + 90) * DAY;
  await assert.rejects(open(o, {}, new Date(protectionEnds + 1)), code("window_closed"));
  await open(o, {}, new Date(protectionEnds));
});

test("something not delivered can be reported once it's overdue", { skip }, async () => {
  const who = await user();
  const o = { ...(await paid(s, { who })), who };
  o.line = (await linesOf(o.sub))[0];
  const { paidAt } = await db.marketOrder.findUniqueOrThrow({ where: { id: o.orderId } });
  const due = paidAt.getTime() + 16 * DAY;
  await assert.rejects(open(o, { kind: "NOT_RECEIVED" }, new Date(due - 1)), code("not_yet"));
  await open(o, { kind: "NOT_RECEIVED" }, new Date(due));
});

/** One paid visit, put straight in the database: checkout for services is a later sprint. */
async function visit(over = {}, deposit = 2500) {
  const who = await user(), sh = await shop();
  const category = await db.marketCategory.create({ data: { slug: "sv-" + rnd(), name: "Services" } });
  const l = await db.marketListing.create({ data: { sellerId: sh.seller.id, type: "SERVICE", status: "APPROVED", title: "Visit", slug: "v-" + rnd(), description: "x", categoryId: category.id, priceCents: 10_000 } });
  const endAt = new Date(Date.now() - DAY);
  const o = await db.marketOrder.create({
    data: {
      buyerId: who.id, status: "PAID", paidAt: new Date(Date.now() - 5 * DAY), subtotalCents: 10_000, shippingCents: 0, totalCents: 10_000, transferGroup: "mkt_" + rnd() + rnd(), expiresAt: new Date(), simulated: true,
      payments: { create: { kind: "DEPOSIT", attempt: 1, status: "PAID", amountCents: deposit, totalCents: deposit, expiresAt: new Date() } },
      subOrders: { create: { sellerId: sh.seller.id, status: "PAID", itemsCents: 10_000, shippingCents: 0, platformFeeCents: 1500, sellerNetCents: 8500, lines: { create: { listingId: l.id, titleSnapshot: "Visit", type: "SERVICE", quantity: 1, unitPriceCents: 10_000, grossCents: 10_000, platformFeeCents: 1500, termsSnapshot: {}, termsHash: "x" } } } },
    }, include: { subOrders: { include: { lines: true } } },
  });
  const line = o.subOrders[0].lines[0];
  const booking = await db.booking.create({ data: { orderLineId: line.id, listingId: l.id, sellerId: sh.seller.id, buyerId: who.id, status: "CONFIRMED", startAt: new Date(endAt.getTime() - HOUR), endAt, timezone: "UTC", serviceAddress: {}, priceCents: 10_000, depositCents: 2500, balanceCents: 7500, cancelFreeHours: 48, ...over } });
  return { orderId: o.id, sub: o.subOrders[0].id, line, who, booking, seller: sh.seller, owner: sh.owner };
}

test("a service counts from when it was completed, or from its end time, and asks for no more than was paid", { skip }, async () => {
  const o = await visit();
  await assert.rejects(open(o, { kind: "SERVICE_PROBLEM" }, new Date(o.booking.endAt.getTime() - 1)), code("not_yet"));
  await assert.rejects(open(o, { kind: "SERVICE_PROBLEM", requestedCents: 2501 }), code("bad_amount"));
  const { id } = await open(o, { kind: "SERVICE_PROBLEM" }, o.booking.endAt);
  const c = await get(id);
  assert.deepEqual([c.bookingId, c.requestedCents], [o.booking.id, 2500]);
  const done = await visit({ status: "COMPLETED", completedAt: new Date(Date.now() - 2 * HOUR) });
  await assert.rejects(open(done, { kind: "SERVICE_PROBLEM" }, new Date(done.booking.completedAt.getTime() - 1)), code("not_yet"));
  await open(done, { kind: "SERVICE_PROBLEM" }, done.booking.completedAt);
  // Only the deposit was paid, and it's been given back.
  const repaid = await visit();
  await db.marketPayment.updateMany({ where: { orderId: repaid.orderId }, data: { refundedCents: 2500 } });
  await assert.rejects(open(repaid, { kind: "SERVICE_PROBLEM" }), code("refunded"));
  await assert.rejects(open(await visit({ status: "CANCELED_BY_SELLER" }), { kind: "SERVICE_PROBLEM" }), code("not_yet"));
});

test("refunded, disputed at the bank, or canceled: no case", { skip }, async () => {
  const back = await order();
  await giveBack(s, back, {});
  await assert.rejects(open(back), code("refunded"));
  const half = await order();
  await giveBack(s, half, { lines: [{ lineId: half.line.id, cents: 4000 }] });
  await assert.rejects(open(half, { requestedCents: 1001 }), code("bad_amount"));
  assert.equal((await get((await open(half)).id)).requestedCents, 1000);
  const disputed = await order();
  const dp = await sim.openSimulatedDispute(s.store, { chargeId: disputed.payment.stripeChargeId, seed: rnd() });
  const told = (type) => event(s, type, { id: dp.id, charge: disputed.payment.stripeChargeId, payment_intent: disputed.payment.stripePaymentIntentId, amount: 6000 });
  assert.equal((await told("charge.dispute.created")).status, 200);
  await assert.rejects(open(disputed), (err) => code("chargeback_open")(err) && /bank is handling it/.test(err.message));
  await sim.decideSimulatedDispute(s.store, dp.id, "win");
  assert.equal((await told("charge.dispute.closed")).status, 200);
  await open(disputed);
  const canceled = await order();
  await db.marketSubOrder.update({ where: { id: canceled.sub }, data: { status: "CANCELED" } });
  await assert.rejects(open(canceled), code("canceled"));
});

test("one unresolved case per item, however many people press at once", { skip }, async () => {
  const o = await order({ items: [[{}, 2]] });
  const tries = await Promise.allSettled([1, 2, 3, 4].map(() => open(o)));
  assert.equal(tries.filter((t) => t.status === "fulfilled").length, 1);
  for (const t of tries) if (t.status === "rejected") assert.equal(t.reason.code, "case_open");
  assert.equal((await activeHolds(o.sub)).length, 1);
  // The database holds the line by itself, whatever the code does.
  const { id } = tries.find((t) => t.status === "fulfilled").value;
  const { messages: _m, id: _id, policySnapshot, ...copy } = await get(id);
  await assert.rejects(db.marketCase.create({ data: { ...copy, policySnapshot } }), (err) => err.code === "P2002");
  await db.marketCase.create({ data: { ...copy, policySnapshot, status: "WITHDRAWN" } });
  await assert.rejects(db.marketCase.create({ data: { ...copy, policySnapshot, status: "RESOLVED", quantity: 0 } }), /MarketCase_amounts/);
  // Once it's withdrawn, there can be another.
  await act(o, id, "WITHDRAW");
  await open(o);
});

test("two items from one shop can each have a case, with a hold each", { skip }, async () => {
  const o = await order({ items: [[{}, 1], [{}, 1]] });
  const [a, b] = await linesOf(o.sub);
  const one = await open(o, { lineId: a.id }), two = await open(o, { lineId: b.id });
  assert.deepEqual((await activeHolds(o.sub)).map((h) => h.refId).sort(), [one.id, two.id].sort());
  await act(o, one.id, "WITHDRAW");
  assert.equal((await activeHolds(o.sub)).length, 2, "withdrawing lifts no hold: an admin does that");
});

test("the amount and quantity have to fit the item", { skip }, async () => {
  const o = await order({ items: [[{ priceCents: 1000 }, 3]] });
  for (const [over, want] of [[{ quantity: 4 }, "bad_quantity"], [{ quantity: 0 }, "bad_quantity"], [{ quantity: 1, requestedCents: 1001 }, "bad_amount"], [{ requestedCents: 0 }, "bad_amount"], [{ statement: "  short  " }, "text_length"], [{ statement: "x".repeat(4001) }, "text_length"]]) await assert.rejects(open(o, over), code(want));
  // With the wider cap, a claim can reach the whole order (3,000 and 1,000 shipping). A return can't.
  await policy({ "protection.claimCap": "order_amount_paid" });
  await assert.rejects(open(o, { kind: "RETURN", requestedCents: 1001 }), code("bad_amount"));
  await assert.rejects(open(o, { requestedCents: 4001 }), code("bad_amount"));
  assert.equal((await get((await open(o, { requestedCents: 4000 })).id)).requestedCents, 4000);
});

test("nobody on the shop's team can open a case on its order, and somebody else's item isn't found", { skip }, async () => {
  const o = await order();
  await assert.rejects(open(o, { who: await user() }), code("not_found"));
  await db.sellerMember.create({ data: { sellerId: o.seller.id, userId: o.who.id, role: "STAFF" } });
  await assert.rejects(open(o), code("own_shop"));
  const form = await views.loadCaseForm(o.orderId, o.who.id);
  assert.ok(form.lines[0].kinds.every((k) => /team that sold this/.test(k.problem)));
  assert.equal(await views.loadCaseForm(o.orderId, (await user()).id), null);
});

test("five cases a day for each person, and a refused one doesn't count", { skip }, async () => {
  const o = await order({ items: Array.from({ length: 6 }, () => [{}, 1]) });
  const lines = await linesOf(o.sub);
  for (let i = 0; i < 6; i++) await assert.rejects(open(o, { lineId: lines[0].id, quantity: 9 }), code("bad_quantity"));
  for (const l of lines.slice(0, 5)) await open(o, { lineId: l.id });
  await assert.rejects(open(o, { lineId: lines[5].id }), (err) => code("rate_limited")(err) && err.status === 429);
  await open(await order());
});

test("thirty messages an hour, on either side, with one email an hour about them", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  const now = new Date(Math.ceil(Date.now() / HOUR) * HOUR);
  mails.length = 0;
  const say = (body) => quiet(() => cases.postMessage({ caseId: id, who: { side: "BUYER", buyerId: o.who.id }, body, now }));
  for (let i = 0; i < 30; i++) await say("Message " + i);
  await assert.rejects(say("One too many"), (err) => code("rate_limited")(err) && err.status === 429);
  assert.equal(await db.marketNotification.count({ where: { kind: "SELLER_CASE", ref: { startsWith: id + ":MESSAGE" } } }), 1);
  await quiet(() => cases.postMessage({ caseId: id, who: { side: "SELLER", sellerId: o.seller.id, userId: o.owner.id }, body: "Sorry about that" }));
  const c = await get(id);
  assert.equal(c.messages.filter((m) => m.authorRole === "BUYER").length, 30);
  assert.equal(c.messages.filter((m) => m.authorRole === "SELLER")[0].authorUserId, o.owner.id);
  assert.ok(!JSON.stringify(mails).includes("Sorry about that"));
  const other = await shop();
  await assert.rejects(quiet(() => cases.postMessage({ caseId: id, who: { side: "SELLER", sellerId: other.seller.id, userId: other.owner.id }, body: "Not mine" })), code("not_found"));
});

test("messages can't be edited, deleted or emptied out", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  const [m] = (await get(id)).messages;
  await assert.rejects(db.marketCaseMessage.update({ where: { id: m.id }, data: { body: "Changed" } }), /append-only/);
  await assert.rejects(db.marketCaseMessage.delete({ where: { id: m.id } }), /append-only/);
  await assert.rejects(db.$executeRawUnsafe('TRUNCATE "MarketCaseMessage"'), /append-only/);
  await assert.rejects(db.marketCase.delete({ where: { id } }));
  assert.equal((await get(id)).messages[0].body, m.body);
});

test("agreeing to a refund records an offer and moves no money", { skip }, async () => {
  const o = await order();
  const ledger = () => db.marketLedgerEntry.count({ where: { orderId: o.orderId } });
  const entries = await ledger();
  const { id } = await open(o);
  await answer(o, id, "ACCEPT_REFUND", { note: "Our mistake" });
  const c = await get(id);
  assert.deepEqual([c.status, c.proposedOutcome, c.proposedCents, c.outcome, c.resolvedCents, c.marketRefundId], ["SELLER_RESPONDED", "REFUND_FULL", 5000, null, null, null]);
  assert.ok(c.sellerRespondedAt);
  assert.deepEqual([await ledger(), await db.marketRefund.count({ where: { orderId: o.orderId } }), s.made("createRefund").length, (await activeHolds(o.sub)).length], [entries, 0, 0, 1]);
  assert.deepEqual(c.messages.map((m) => m.authorRole), ["SYSTEM", "SYSTEM", "SELLER"]);
  await assert.rejects(answer(o, id, "DECLINE", { note: "Changed my mind" }), code("wrong_status"));
  assert.equal(await db.notification.count({ where: { userId: plainAdmin.id, link: "/admin/market/cases/" + id, title: { contains: "agreed to refund" } } }), 1);
});

test("a partial offer is less than what was asked, and saying no needs a reason", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  for (const cents of [undefined, 0, 5000, 5001, 1.5]) await assert.rejects(answer(o, id, "OFFER_PARTIAL", { cents }), code("bad_amount"), String(cents));
  await assert.rejects(answer(o, id, "DECLINE"), code("text_length"));
  await assert.rejects(answer(o, id, "APPROVE_RETURN", { note: " " }), code("text_length"));
  await answer(o, id, "OFFER_PARTIAL", { cents: 4999 });
  assert.deepEqual([(await get(id)).proposedOutcome, (await get(id)).proposedCents], ["REFUND_PARTIAL", 4999]);
});

test("a return goes there and back, and can't be withdrawn once it's on its way", { skip }, async () => {
  const o = await order();
  const { id } = await open(o, { kind: "RETURN" });
  mails.length = 0;
  await answer(o, id, "APPROVE_RETURN", { note: "Send it to " + ADDRESS });
  assert.equal(mails[0].to, o.who.email);
  await assert.rejects(answer(o, id, "RETURN_RECEIVED"), code("wrong_status"));
  await assert.rejects(act(o, id, "RETURN_SENT"), code("bad_tracking"));
  await act(o, id, "RETURN_SENT", { shipment: { carrier: "UPS", trackingNumber: "1z 999 aa1" } });
  assert.deepEqual([(await get(id)).returnCarrier, (await get(id)).returnTracking], ["UPS", "1Z999AA1"]);
  await assert.rejects(act(o, id, "WITHDRAW"), code("wrong_status"));
  await answer(o, id, "RETURN_RECEIVED");
  const c = await get(id);
  assert.equal(c.status, "RETURN_RECEIVED");
  assert.ok(c.returnReceivedAt);
  const trail = await db.auditLog.findMany({ where: { resourceId: id } });
  assert.ok(!JSON.stringify([mails, trail, await db.notification.findMany({ where: { link: { contains: id } } })]).includes(ADDRESS), "the return address stays in the case");
});

test("two answers at once: one counts", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  const r = await Promise.allSettled([answer(o, id, "ACCEPT_REFUND"), answer(o, id, "DECLINE", { note: "No thanks" }), answer(o, id, "OFFER_REPLACEMENT")]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((await db.auditLog.count({ where: { resourceId: id } })), 2);
});

test("the sweep sends an overdue case to an admin once, and leaves the rest alone", { skip }, async () => {
  const [late, fresh, answered] = [await order(), await order(), await order()];
  const start = new Date();
  const a = await open(late, {}, start), b = await open(fresh, {}, new Date(start.getTime() + 1)), c = await open(answered, {}, start);
  await answer(answered, c.id, "DECLINE", { note: "It was fine" });
  const now = new Date(start.getTime() + 48 * HOUR);
  site.on = false;
  assert.deepEqual([(await cases.sweepCases({ now })).off, (await get(a.id)).status], [true, "OPEN"]);
  site.on = true;
  await quiet(() => cases.sweepCases({ now: new Date(now.getTime() - 1) }));
  assert.equal((await get(a.id)).status, "OPEN", "a millisecond early");
  mails.length = 0;
  const runs = await quiet(() => Promise.all([cases.sweepCases({ now }), cases.sweepCases({ now })]));
  assert.equal(runs.reduce((n, r) => n + r.escalated, 0), runs[0].due > runs[1].due ? runs[0].due : runs[1].due);
  assert.deepEqual([(await get(a.id)).status, (await get(b.id)).status, (await get(c.id)).status], ["ESCALATED", "OPEN", "SELLER_RESPONDED"]);
  assert.equal((await quiet(() => cases.sweepCases({ now }))).due, 0);
  assert.equal(await db.auditLog.count({ where: { resourceId: a.id, action: "market.case.time_out" } }), 1);
  assert.equal((await get(a.id)).escalatedAt.getTime(), now.getTime());
  const told = await db.notification.findMany({ where: { link: { contains: a.id }, title: { in: ["A case went to our team", "Our team is looking at your case"] } }, select: { userId: true } });
  assert.deepEqual(told.map((t) => t.userId).sort(), [late.who.id, late.owner.id].sort());
  assert.equal(await db.notification.count({ where: { userId: plainAdmin.id, link: "/admin/market/cases/" + a.id, title: { contains: "needs a decision" } } }), 1);
  assert.equal((await activeHolds(late.sub)).length, 1);
  assert.equal(await db.marketRefund.count({ where: { orderId: late.orderId } }), 0);
});

test("lifting one hold leaves the case's hold, and the other way round", { skip }, async () => {
  const o = await order();
  await open(o);
  await db.$transaction((tx) => holds.placePayoutHold(tx, { subOrderId: o.sub, reason: "MANUAL", note: "Look", by: "system", now: new Date() }));
  const manual = (await activeHolds(o.sub)).find((h) => h.reason === "MANUAL");
  await db.$transaction((tx) => holds.releasePayoutHold(tx, { holdId: manual.id, note: "Fine", by: "system", now: new Date() }));
  assert.deepEqual((await activeHolds(o.sub)).map((h) => h.reason), ["CASE"]);
});

const API = "market/cases/[id]/", RESPOND = "market/seller/cases/[id]/respond";

test("a stranger and another seller get a 404 everywhere, and nothing changes", { skip }, async () => {
  const o = await order(), other = await order();
  const { id } = await open(o);
  for (const u of [await user(), other.owner, other.who]) {
    assert.equal((await call(API + "index", u, { id, method: "GET" })).code, 404);
    assert.equal((await call(API + "messages", u, { id, body: { body: "Hello" } })).code, 404);
    assert.equal((await call(API + "actions", u, { id, body: { action: "WITHDRAW" } })).code, 404);
    assert.equal((await call(RESPOND, u, { id, body: { action: "ACCEPT_REFUND" } })).code, 404);
    for (const p of ["account/market-cases/[id]", "account/seller/cases/[id]"]) assert.equal((await page(p, u, { params: { id } })).notFound, true, p);
    assert.ok(!JSON.stringify((await call("market/cases/index", u, { method: "GET" })).body).includes(id));
  }
  assert.ok(!JSON.stringify((await call("market/seller/cases/index", other.owner, { method: "GET", query: { view: "all" } })).body).includes(id));
  assert.equal((await call(API + "index", null, { id, method: "GET" })).code, 401);
  // The library checks again by itself.
  await assert.rejects(quiet(() => cases.sellerRespond({ caseId: id, sellerId: other.seller.id, userId: other.owner.id, action: "ACCEPT_REFUND", by: by(other.owner) })), code("not_found"));
  await assert.rejects(quiet(() => cases.buyerAct({ caseId: id, buyerId: other.who.id, action: "WITHDRAW", by: by(other.who) })), code("not_found"));
  const c = await get(id);
  assert.deepEqual([c.status, c.messages.length], ["OPEN", 1]);
});

test("staff can write but not answer; a manager can; and each side keeps to its own buttons", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  const [staff, manager] = [await member(o, "STAFF"), await member(o, "MANAGER")];
  assert.equal((await call(API + "index", staff, { id, method: "GET" })).code, 200);
  assert.equal((await call(API + "messages", staff, { id, body: { body: "We're looking into it" } })).code, 201);
  for (const action of ["ACCEPT_REFUND", "DECLINE", "RETURN_RECEIVED"]) assert.equal((await call(RESPOND, staff, { id, body: { action, note: "Because" } })).code, 403, action);
  assert.equal((await get(id)).status, "OPEN");
  assert.deepEqual((await call(API + "index", staff, { id, method: "GET" })).body.case.actions, []);
  assert.equal((await call(API + "actions", manager, { id, body: { action: "WITHDRAW" } })).code, 404);
  assert.equal((await call(RESPOND, o.who, { id, body: { action: "ACCEPT_REFUND" } })).code, 404);
  // The buyer joins the team later. They still can't answer their own case.
  await db.sellerMember.create({ data: { sellerId: o.seller.id, userId: o.who.id, role: "MANAGER" } });
  assert.equal((await call(RESPOND, o.who, { id, body: { action: "ACCEPT_REFUND" } })).code, 404);
  assert.equal((await page("account/seller/cases/[id]", o.who, { params: { id } })).notFound, true);
  assert.equal((await call(RESPOND, manager, { id, body: { action: "ACCEPT_REFUND", outcome: "REFUND_FULL" } })).code, 400);
  await db.seller.update({ where: { id: o.seller.id }, data: { status: "CLOSED" } }).catch(() => db.seller.update({ where: { id: o.seller.id }, data: { status: "DRAFT" } }));
  assert.equal((await call(RESPOND, manager, { id, body: { action: "ACCEPT_REFUND" } })).code, 403);
  await db.seller.update({ where: { id: o.seller.id }, data: { status: "SUSPENDED" } });
  assert.equal((await call(RESPOND, manager, { id, body: { action: "ACCEPT_REFUND" } })).code, 200);
  assert.equal((await get(id)).status, "SELLER_RESPONDED");
});

test("a seller sees the buyer's name and nothing else about them, and nobody sees admin notes", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  await db.marketCaseMessage.create({ data: { caseId: id, authorRole: "ADMIN", body: "PRIVATE NOTE", adminOnly: true } });
  const seller = JSON.stringify((await call(API + "index", o.owner, { id, method: "GET" })).body);
  const buyer = JSON.stringify((await call(API + "index", o.who, { id, method: "GET" })).body);
  assert.ok(seller.includes(TELLTALE) && seller.includes('"buyerName":"Test"'));
  assert.ok(!seller.includes(o.who.email) && !seller.includes(o.who.id));
  for (const text of [seller, buyer]) assert.ok(!text.includes("PRIVATE NOTE") && !text.includes("policySnapshot"));
  const p = await page("account/seller/cases/[id]", o.owner, { params: { id } });
  assert.ok(p.html.includes("Send answer") && !p.html.includes("PRIVATE NOTE"));
  assert.ok((await page("account/market-cases/[id]", o.who, { params: { id } })).html.includes("Withdraw this case"));
  assert.ok((await page("account/market-cases/index", o.who)).html.includes(o.line.titleSnapshot));
  assert.ok((await page("account/seller/cases/index", o.owner)).html.includes("Open and answer"));
});

test("with the marketplace off, or a policy unset, cases are off and say so", { skip }, async () => {
  const o = await order();
  const body = { lineId: o.line.id, kind: "RETURN", quantity: 1, statement: TELLTALE };
  await policy({ "returns.restockingFeeBps": null });
  const off = await call("market/cases/index", o.who, { body });
  assert.deepEqual([off.code, off.body.code], [503, "policy_not_configured"]);
  assert.match(off.body.error, /isn't open on Fixer Market yet/);
  await policy({ "cases.sellerResponseHours": null });
  assert.equal((await call("market/cases/index", o.who, { body: { ...body, kind: "NOT_AS_DESCRIBED" } })).code, 503);
  assert.equal(await db.marketCase.count({ where: { orderId: o.orderId } }), 0);
  await policy();
  const { body: made, code: created } = await call("market/cases/index", o.who, { body });
  assert.equal(created, 201);
  site.on = false;
  for (const [route, method] of [["market/cases/index", "GET"], ["market/cases/index", "POST"], [API + "index", "GET"], [API + "messages", "POST"], [API + "actions", "POST"], [RESPOND, "POST"], ["market/seller/cases/index", "GET"]]) assert.equal((await call(route, o.who, { id: made.id, method, body })).code, 404, route + " " + method);
  for (const [p, o2] of [["account/market-cases/index", {}], ["account/market-cases/new", { query: { order: o.orderId } }], ["account/market-cases/[id]", { params: { id: made.id } }], ["account/seller/cases/index", {}], ["account/seller/cases/[id]", { params: { id: made.id } }], ["market/protection", {}]]) assert.equal((await page(p, o.who, o2)).notFound, true, p);
});

test("the sweep button is for admins and leaves an audit entry", { skip }, async () => {
  const o = await order();
  const { id } = await open(o);
  await db.marketCase.update({ where: { id }, data: { sellerDueAt: new Date(Date.now() - 1) } });
  const runs = () => db.auditLog.count({ where: { action: "market.case.sweep_run" } });
  const before = await runs();
  assert.ok([401, 403].includes((await call("admin/market/cases/sweep", o.who)).code));
  assert.deepEqual([await runs(), (await get(id)).status], [before, "OPEN"]);
  assert.equal((await call("admin/market/cases/sweep", plainAdmin)).code, 200);
  assert.deepEqual([await runs(), (await get(id)).status], [before + 1, "ESCALATED"]);
});

test("buyer protection is only mentioned once its text is published, and a draft never shows on production", { skip }, async () => {
  const o = await order();
  const form = () => page("account/market-cases/new", o.who, { query: { order: o.orderId } });
  const MENTION = /buyer protection|\/market\/protection/i;
  assert.equal((await page("market/protection", null)).notFound, true);
  assert.doesNotMatch((await form()).html, MENTION);
  const last = await db.marketDocument.aggregate({ where: { kind: "BUYER_PROTECTION" }, _max: { version: true } });
  const make = (body, status, n) => db.marketDocument.create({ data: { kind: "BUYER_PROTECTION", version: (last._max.version ?? 0) + n, title: "Buyer protection", body, bodyHash: "x", status, createdBy: "test", publishedAt: new Date() } });
  const doc = await make("DRAFT, not counsel reviewed.\n\nSome words.", "DRAFT", 1);
  assert.equal((await page("market/protection", null)).notFound, true, "saved but not published");
  await db.marketDocument.update({ where: { id: doc.id }, data: { status: "PUBLISHED" } });
  const shown = await page("market/protection", null);
  assert.match(shown.html, /Some words/);
  assert.match(shown.html, /DRAFT, not counsel reviewed<\/span>/);
  assert.match((await form()).html, MENTION);
  const { id } = await open(o);
  assert.equal((await get(id)).protectionDocumentId, doc.id);
  assert.match((await page("account/market-cases/[id]", o.who, { params: { id } })).html, MENTION);
  site.env = "production";
  assert.equal((await page("market/protection", null)).notFound, true);
  assert.doesNotMatch((await page("account/market-cases/[id]", o.who, { params: { id } })).html, MENTION);
  await db.marketDocument.update({ where: { id: doc.id }, data: { status: "RETIRED" } });
  await make("The real text.", "PUBLISHED", 2);
  assert.match((await page("market/protection", null)).html, /The real text/);
});
