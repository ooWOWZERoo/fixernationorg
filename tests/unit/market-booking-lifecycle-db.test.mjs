// What happens to a booking after its deposit (SP-M4c) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
// The marketplace is off in all of these (see _market-money.mjs): what was booked is still finished.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails, terms } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, account, api, audits, base, checkLedger, code, db, finalize, giveBack, order, owed, plainAdmin, prepare, quiet, refunds, reversals, rnd, shop, sim, site, skip, stripe, superAdmin, sweep, transfers, user } from "./_market-money.mjs";

const HOUR = 3_600_000, MIN = 60_000;
const ADDRESS = { line1: "12 Hidden Lane", line2: "", city: "Carlisle", state: "PA", zip: "17013", county: "" };
const RULES = { cancelFreeHours: "48", serviceReleaseDays: "7", balanceDueDays: "7", reservationMinutes: "30" };
let checkout, life, balance, notify;

before(async () => {
  await prepare();
  if (skip) return;
  for (const [name, value] of Object.entries(RULES)) await db.setting.upsert({ where: { key: "market.rules." + name }, create: { key: "market.rules." + name, value }, update: { value } });
  Object.assign(base, {
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
  });
  checkout = loadServer("src/lib/market/booking-checkout.ts", base);
  life = loadServer("src/lib/market/booking-lifecycle.ts", base);
  balance = loadServer("src/lib/market/booking-balance.ts", base);
  notify = loadServer("src/lib/market/order-notify.ts", base);
  await db.setting.deleteMany({ where: { key: "market.payoutsPaused" } });
  // Bookings an earlier run left waiting belong to a gateway that's gone.
  await db.booking.updateMany({ where: { status: "AWAITING_BALANCE" }, data: { balanceDueAt: new Date(Date.now() + 9e9) } });
});
after(async () => {
  // The payout runs here are at made-up times, so the next one has to start from nothing.
  if (!skip) await db.setting.deleteMany({ where: { key: "market.payout.lastSweepAt" } });
  await disconnect();
});

const actor = (who) => ({ actor: { id: who.id, email: who.email }, ip: "1.2.3.4" });
const refused = (code) => (err) => { assert.equal(err.code, code, String(err)); return true; };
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
const booking = (c) => db.booking.findUniqueOrThrow({ where: { id: c.bookingId } });
const part = (c) => db.marketSubOrder.findUniqueOrThrow({ where: { id: c.sub } });
const seller = (c) => ({ bookingId: c.bookingId, sellerId: c.s.seller.id, by: actor(c.s.owner) });
const complete = (c, now = plus(c.startAt, HOUR)) => quiet(() => life.completeBooking({ ...seller(c), now }));
const noShow = (c, now = plus(c.startAt, HOUR)) => quiet(() => life.markNoShow({ ...seller(c), now }));
const buyerCancels = (c, now, expected, reason = null) => quiet(() => life.cancelBooking({ bookingId: c.bookingId, who: { side: "BUYER", buyerId: c.who.id }, reason, expected, by: actor(c.who), now }, async () => c.g.gw));
const sellerCancels = (c, now, reason = "The van broke down") => quiet(() => life.cancelBooking({ bookingId: c.bookingId, who: { side: "SELLER", sellerId: c.s.seller.id }, reason, expected: "refund", by: actor(c.s.owner), now }, async () => c.g.gw));
/** Stripe checks a page's length against its own clock, so that has to be at `now` too. */
const realNow = Date.now;
const atStripe = (gw, now) => ({ ...gw, createCheckoutSession: async (i) => {
  if (now) Date.now = () => now.getTime();
  try { return await gw.createCheckoutSession(i); } finally { Date.now = realNow; }
} });
const payPage = (c, now, over = {}) => quiet(() => balance.payBalance({ bookingId: c.bookingId, buyer: { id: c.who.id, email: c.who.email }, by: actor(c.who), ...over }, { gateway: atStripe(c.g.gw, now), automaticTax: false, now }));
const balances = (c) => db.marketPayment.findMany({ where: { orderId: c.orderId, kind: "BALANCE" }, orderBy: { attempt: "asc" } });
const lastSession = async (c) => (await balances(c)).at(-1).stripeCheckoutSessionId;
const payAtStripe = async (c, opts) => sim.paySimulatedSession(c.g.store, { sessionId: await lastSession(c), transferGroup: c.transferGroup, ...opts });
const record = async (c, now) => (await quiet(async () => finalize(c.g.gw, await lastSession(c), now))).state;
const expire = (c, now, over = {}) => quiet(() => life.runBookingSweep({ loadGateway: async () => c.g.gw, now, limit: 500, ...over }));
/** Done an hour after the start, and paid an hour after that. */
async function finished(opts) {
  const c = await booked(opts), paidAt = plus(c.startAt, 2 * HOUR);
  await complete(c);
  await payPage(c, plus(c.startAt, HOUR + MIN));
  await payAtStripe(c);
  assert.equal(await record(c, paidAt), "paid");
  return { ...c, paidAt };
}
const sent = async (c) => (await transfers(c.sub)).filter((t) => t.status === "SENT").map((t) => t.amountCents).sort((a, b) => a - b);
const actions = async (c) => (await audits(c.bookingId)).map((a) => a.action);
const told = async (c) => (await db.marketNotification.findMany({ where: { ref: c.bookingId, kind: { startsWith: "BOOKING_" } } })).map((n) => n.kind.replace("BOOKING_", "")).sort();
/** An admin orders page the way a Super Admin sees it, with what its API answers. */
async function adminPage(file, { id, query = {} } = {}) {
  const data = (await api("admin/market/orders/" + (id ? "[id]/index" : "index"), { as: superAdmin, id, method: "GET", ...(id ? {} : { query }) })).body;
  const ui = loadServer("src/components/admin/market/ui.tsx", base);
  const mod = loadServer("src/pages/admin/market/orders/" + file + ".tsx", {
    ...base, "@/lib/market/admin-page": {}, "@/components/layout/AdminLayout": { AdminLayout: ({ children }) => children },
    "@/components/admin/market/ui": { ...ui, useApi: () => ({ state: { status: "ready", data }, reload() {} }) },
    "next/router": { useRouter: () => ({ query: { ...query, ...(id ? { id } : {}) }, isReady: true }) },
  });
  return renderToStaticMarkup(React.createElement(mod.default, { isSuper: true, market: { on: true, locked: false, environment: "Preview" } }));
}
/** Nobody is owed anything, and every journal adds up. */
async function settled(c, { seller: owedCents = 0, revenue, commission = 0, expense = 0 }) {
  await checkLedger(assert, c.orderId);
  assert.equal(await owed(c.sub), owedCents, "seller");
  assert.equal(0 - (await account(c.orderId, "PLATFORM_REVENUE")), revenue, "our fee, less the commission it pays for");
  assert.equal(0 - (await account(c.orderId, "COMMISSION_PAYABLE")), commission, "commission");
  assert.equal(await account(c.orderId, "PROCESSING_EXPENSE"), expense, "card fee on us");
}
const free = async (c) => { const r = await start(c.s, await user(), c.g, c.startAt); assert.ok(r.bookingId, "the time can be booked again"); };

// ---- done and paid -----------------------------------------------------------------

test("done, then paid: seven days later the seller gets both parts, each from its own charge", { skip }, async () => {
  const c = await booked({ affiliate: true });
  await assert.rejects(complete(c, c.startAt), refused("not_started"), "at the start itself");
  await assert.rejects(complete(c, plus(c.startAt, -1)), refused("not_started"));
  const doneAt = plus(c.startAt, 1);
  assert.deepEqual(await complete(c, doneAt), { status: "AWAITING_BALANCE" });
  assert.deepEqual(await complete(c, plus(doneAt, DAY)), { status: "AWAITING_BALANCE" }, "a second click");
  let b = await booking(c);
  assert.deepEqual([b.completedAt.getTime(), b.balanceDueAt.getTime(), b.autoReleaseAt], [doneAt.getTime(), plus(doneAt, 7 * DAY).getTime(), null]);
  assert.equal((await part(c)).status, "PAID", "nothing can be paid out yet");

  const { url } = await payPage(c, plus(doneAt, HOUR));
  const [p] = await balances(c);
  assert.deepEqual([p.status, p.amountCents, p.attempt], ["OPEN", 7500, 2]);
  const asked = c.g.sent.at(-1);
  assert.deepEqual([asked.idempotencyKey, asked.lines.map((l) => l.unitAmountCents), asked.expiresAt * 1000], ["mkt-balance-" + c.bookingId + "-2", [7500], p.expiresAt.getTime()]);
  assert.match(asked.successUrl, new RegExp("/account/bookings/" + c.bookingId + "\\?checkout=success$"));
  assert.doesNotMatch(JSON.stringify(asked), /Hidden Lane|17013/);
  assert.equal((await payPage(c, plus(doneAt, 2 * HOUR))).url, url, "the same page again");
  assert.equal((await balances(c)).length, 1);

  await payAtStripe(c);
  const paidAt = plus(doneAt, 3 * HOUR);
  assert.deepEqual((await Promise.all([record(c, paidAt), record(c, paidAt)])).sort(), ["already_paid", "paid"]);
  b = await booking(c);
  const due = plus(paidAt, 7 * DAY);
  assert.deepEqual([b.status, b.autoReleaseAt.getTime(), (await part(c)).payoutEligibleAt.getTime()], ["COMPLETED", due.getTime(), due.getTime()]);
  const o = await order(c.orderId);
  assert.deepEqual([o.totalCents, o.subOrders[0].sellerNetCents, o.subOrders[0].status], [10_000, 8149, "DELIVERED"]);
  await assert.rejects(payPage(c, paidAt), refused("wrong_status"));

  assert.equal(await owed(c.sub), 8149);
  await sweep(c.g, { now: plus(due, -1) });
  assert.deepEqual(await sent(c), []);
  await sweep(c.g, { now: due });
  assert.deepEqual(await sent(c), [2500, 5649], "8,149 in two transfers, neither more than its charge");
  const sources = c.g.made("createTransfer").filter((t) => t.input.metadata.marketSubOrderId === c.sub).map((t) => t.input.sourceTransactionId);
  assert.equal(new Set(sources.filter(Boolean)).size, 2);
  await settled(c, { revenue: 1000, commission: 500 });
  assert.equal((await part(c)).status, "COMPLETED");
  assert.deepEqual((await actions(c)).filter((a) => /completed|balance_paid|payout_wait|balance_payment_opened/.test(a)).sort(), ["market.booking.balance_paid", "market.booking.balance_payment_opened", "market.booking.completed", "market.booking.payout_wait_started"]);
  assert.deepEqual(await told(c), ["BUYER_BALANCE_DUE", "BUYER_BALANCE_PAID", "SELLER_BALANCE_DUE", "SELLER_BALANCE_PAID"]);
  assert.ok(!(await db.auditLog.findMany({ where: { resourceId: { in: [c.bookingId, c.orderId] } } })).some((a) => /Hidden Lane/.test(JSON.stringify(a))));
  assert.ok(!mails.some((m) => /Hidden Lane/.test(JSON.stringify(m)) && m.to === c.who.email));
});

test("a new seller waits their longer time instead, not on top", { skip }, async () => {
  const c = await finished({ seller: { tier: "NEW", activatedAt: new Date() } });
  assert.equal((await booking(c)).autoReleaseAt.getTime(), plus(c.paidAt, 14 * DAY).getTime());
});

test("a 100% deposit has nothing left to ask for: done starts the wait", { skip }, async () => {
  const c = await booked({ depositBps: 10_000 }), now = plus(c.startAt, HOUR);
  assert.deepEqual(await complete(c, now), { status: "COMPLETED" });
  assert.equal((await booking(c)).autoReleaseAt.getTime(), plus(now, 7 * DAY).getTime());
  await assert.rejects(payPage(c, now), refused("wrong_status"));
  await sweep(c.g, { now: plus(now, 7 * DAY) });
  await settled(c, { revenue: 1500 });
  assert.equal((await sent(c)).reduce((a, b) => a + b, 0), 10_000 - 1500 - 320);
});

test("the buyer can confirm early. It's written down once and moves no date", { skip }, async () => {
  const c = await finished(), before = await booking(c);
  const confirm = (who = c.who, now = plus(c.paidAt, HOUR)) => quiet(() => life.confirmDone({ bookingId: c.bookingId, buyerId: who.id, by: actor(who), now }));
  await assert.rejects(confirm(await user()), refused("not_found"));
  await Promise.all([confirm(), confirm(c.who, plus(c.paidAt, 2 * HOUR))]);
  const b = await booking(c);
  assert.ok(b.confirmedByBuyerAt);
  assert.equal(b.autoReleaseAt.getTime(), before.autoReleaseAt.getTime());
  await sweep(c.g, { now: plus(before.autoReleaseAt, -1) });
  assert.deepEqual(await sent(c), []);
  assert.equal((await actions(c)).filter((a) => a === "market.booking.buyer_confirmed").length, 1);
  const d = await booked();
  await assert.rejects(quiet(() => life.confirmDone({ bookingId: d.bookingId, buyerId: d.who.id, by: actor(d.who) })), refused("wrong_status"));
});

// ---- the balance page ----------------------------------------------------------------

test("a balance page never outlasts the due time, and isn't opened when Stripe's half hour no longer fits", { skip }, async () => {
  const c = await booked();
  await assert.rejects(payPage(c), refused("wrong_status"), "not done yet");
  await complete(c);
  const { balanceDueAt: due } = await booking(c);
  await assert.rejects(payPage(c, plus(due, -30 * MIN)), refused("balance_too_late"));
  await assert.rejects(payPage(c, plus(due, HOUR)), refused("balance_too_late"));
  assert.equal((await balances(c)).length, 0);
  await payPage(c, plus(due, -2 * HOUR));
  assert.equal((await balances(c))[0].expiresAt.getTime(), due.getTime());
  await payPage(c, plus(due, -2 * DAY)).catch(() => {});
  for (const s of c.g.sent.slice(1)) assert.ok(s.expiresAt * 1000 <= due.getTime());
});

test("an ended page is replaced by a new one with its own number, and two clicks make one", { skip }, async () => {
  const c = await booked();
  await complete(c);
  const now = plus(c.startAt, 2 * HOUR);
  const both = await Promise.allSettled([payPage(c, now), payPage(c, now)]);
  assert.ok(both.some((r) => r.status === "fulfilled"));
  for (const r of both) if (r.status === "rejected") refused("opening")(r.reason);
  assert.equal((await balances(c)).length, 1);
  await payPage(c, plus(now, 25 * HOUR));
  assert.deepEqual((await balances(c)).map((p) => [p.attempt, p.status]), [[2, "EXPIRED"], [3, "OPEN"]]);
  assert.equal(c.g.sent.at(-1).idempotencyKey, "mkt-balance-" + c.bookingId + "-3");
  await assert.rejects(payPage(c, now, { buyer: { id: c.s.owner.id, email: "x" } }), refused("not_found"));
  assert.equal((await booking(c)).status, "AWAITING_BALANCE");
});

test("Stripe failing to open the balance page leaves the booking as it was", { skip }, async () => {
  const c = await booked();
  await complete(c);
  const now = plus(c.startAt, 2 * HOUR), good = c.g.gw;
  c.g.gw = { ...good, createCheckoutSession: async () => { throw new Error("down"); } };
  await assert.rejects(payPage(c, now), refused("stripe_failed"));
  c.g.gw = good;
  assert.deepEqual([(await booking(c)).status, (await order(c.orderId)).status, (await part(c)).status], ["AWAITING_BALANCE", "PAID", "PAID"]);
  assert.ok((await payPage(c, now)).url);
});

// ---- never paid -------------------------------------------------------------------------

test("a balance nobody paid: the page is closed first, then the seller keeps the deposit less its share of the fee", { skip }, async () => {
  const c = await booked({ affiliate: true });
  await complete(c);
  const { balanceDueAt: due } = await booking(c);
  await payPage(c, plus(due, -2 * HOUR));
  await expire(c, plus(due, -1));
  assert.equal((await booking(c)).status, "AWAITING_BALANCE");
  const seen = [], good = c.g.gw;
  c.g.gw = { ...good, expireCheckoutSession: async () => { throw new Error("no answer"); }, retrieveCheckoutSession: async () => { throw new Error("no answer"); } };
  await expire(c, due);
  assert.equal((await booking(c)).status, "AWAITING_BALANCE", "Stripe didn't answer, so it isn't closed");
  c.g.gw = { ...good, expireCheckoutSession: async (i) => { seen.push((await booking(c)).status); return good.expireCheckoutSession(i); } };
  await Promise.all([expire(c, due), expire(c, due)]);
  assert.ok(seen.length > 0 && seen.every((x) => x === "AWAITING_BALANCE"), "Stripe closed it while the booking still waited");
  const b = await booking(c);
  assert.deepEqual([b.status, b.autoReleaseAt.getTime()], ["UNPAID_BALANCE", plus(due, 7 * DAY).getTime()]);
  assert.equal((await actions(c)).filter((a) => a === "market.booking.balance_unpaid").length, 1);
  const o = await order(c.orderId);
  assert.match(o.reviewReason, /balance/i);
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: c.sub, releasedAt: null } }), 0, "in the queue, not held");
  await assert.rejects(payPage(c, plus(due, -2 * HOUR)), refused("wrong_status"));
  await sweep(c.g, { now: plus(due, 7 * DAY) });
  assert.deepEqual(await sent(c), [2500 - 375 - 103]);
  await settled(c, { revenue: 250, commission: 125 });
  assert.deepEqual((await told(c)).filter((k) => /UNPAID/.test(k)), ["BUYER_BALANCE_UNPAID", "SELLER_BALANCE_UNPAID"]);
});

test("paid at the deadline: the run finds it at Stripe and the booking is paid, not closed", { skip }, async () => {
  const c = await booked();
  await complete(c);
  const { balanceDueAt: due } = await booking(c);
  await payPage(c, plus(due, -HOUR));
  await payAtStripe(c);
  await expire(c, due);
  const b = await booking(c);
  assert.equal(b.status, "COMPLETED");
  assert.ok(Math.abs(b.autoReleaseAt - Date.now() - 7 * DAY) < MIN, "seven days from when it was recorded");
  await sweep(c.g, { now: b.autoReleaseAt });
  await settled(c, { revenue: 1500 });
});

test("a balance that comes in after the booking was closed waits for a person, and can be refunded alone", { skip }, async () => {
  const c = await booked();
  await complete(c);
  const { balanceDueAt: due } = await booking(c);
  await payPage(c, plus(due, -HOUR));
  await expire(c, due);
  await payAtStripe(c, { evenIfEnded: true });
  assert.equal(await record(c, plus(due, HOUR)), "late");
  assert.equal((await booking(c)).status, "UNPAID_BALANCE");
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: c.sub, releasedAt: null } }), 1);
  await sweep(c.g, { now: plus(due, 30 * DAY) });
  assert.deepEqual(await sent(c), []);
  await checkLedger(assert, c.orderId);
  await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 7500 }] });
  assert.equal((await balances(c))[0].refundedCents, 7500);
  await checkLedger(assert, c.orderId);
});

// ---- canceled ---------------------------------------------------------------------------

test("canceling 48 hours before is free, to the millisecond", { skip }, async () => {
  const c = await booked({ affiliate: true });
  assert.deepEqual(await buyerCancels(c, plus(c.startAt, -48 * HOUR), "refund"), { outcome: "refund", refund: "done" });
  const [r] = await refunds(c.orderId), b = await booking(c), o = await order(c.orderId);
  assert.deepEqual([r.amountCents, b.status, b.autoReleaseAt, o.status, o.subOrders[0].status], [2500, "CANCELED_BY_BUYER", null, "REFUNDED", "CANCELED"]);
  await settled(c, { seller: -103, revenue: 0 });
  await free(c);
  await buyerCancels(c, plus(c.startAt, -48 * HOUR), "refund");
  assert.equal(c.g.made("createRefund").length, 1, "a second click refunds nothing more");
  await sweep(c.g, { now: plus(c.startAt, 60 * DAY) });
  assert.deepEqual(await sent(c), []);
  assert.deepEqual(await told(c), ["BUYER_CANCELED_IN_TIME", "SELLER_CANCELED_IN_TIME"]);

  const [canceled] = await audits(c.bookingId, "market.booking.canceled");
  assert.ok(canceled.metadata.refundId && !("reason" in canceled.metadata), "the reason stays on the booking");

  // The card fee can be taken over afterwards, by a Super Admin.
  const waive = (as, reason = "First booking") => api("admin/market/orders/[id]/refund", { as, id: c.orderId, body: { action: "waive", refundId: r.id, reason } });
  assert.equal((await waive(plainAdmin)).code, 403);
  const mine = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "SUPER_ADMIN" } });
  await db.sellerMember.create({ data: { sellerId: c.s.seller.id, userId: mine.id, role: "STAFF" } });
  assert.deepEqual([(await waive(mine)).body.code, (await refunds(c.orderId))[0].waivedCents], ["own_order", null], "not for their own shop");
  const ok = await waive(superAdmin);
  assert.deepEqual([ok.code, ok.body.waivedCents], [200, 103], JSON.stringify(ok.body));
  assert.equal((await waive(superAdmin)).code, 409);
  await settled(c, { revenue: 0, expense: 103 });
});

test("at 47:59 the seller keeps the deposit and its commission stands", { skip }, async () => {
  const c = await booked({ affiliate: true }), now = plus(c.startAt, -48 * HOUR + MIN);
  await assert.rejects(buyerCancels(c, now, "refund"), refused("cancel_terms_changed"), "the page still said free");
  assert.equal((await booking(c)).status, "CONFIRMED");
  assert.deepEqual(await buyerCancels(c, now, "deposit_kept", "My mother is ill"), { outcome: "deposit_kept", refund: null });
  const b = await booking(c);
  assert.equal(b.cancelReason, "My mother is ill");
  assert.ok((await audits(c.bookingId, "market.booking.canceled")).every((a) => a.metadata.why === "late" && !("reason" in a.metadata)), "the reason stays on the booking");
  assert.deepEqual([b.status, b.autoReleaseAt.getTime(), (await refunds(c.orderId)).length], ["CANCELED_BY_BUYER", plus(now, 7 * DAY).getTime(), 0]);
  await free(c);
  await sweep(c.g, { now: b.autoReleaseAt });
  assert.deepEqual(await sent(c), [2022]);
  await settled(c, { revenue: 250, commission: 125 });
  assert.deepEqual(await told(c), ["BUYER_CANCELED_LATE", "SELLER_CANCELED_LATE"]);
});

test("the cutoff is the one that was agreed to, whatever the setting says now", { skip }, async () => {
  const c = await booked();
  await db.setting.update({ where: { key: "market.rules.cancelFreeHours" }, data: { value: "72" } });
  try {
    assert.equal((await buyerCancels(c, plus(c.startAt, -49 * HOUR), "refund")).outcome, "refund");
  } finally { await db.setting.update({ where: { key: "market.rules.cancelFreeHours" }, data: { value: "48" } }); }
});

test("missed: only after the start, and the seller keeps the deposit", { skip }, async () => {
  const c = await booked({ affiliate: true });
  await assert.rejects(noShow(c, c.startAt), refused("not_started"));
  const now = plus(c.startAt, 1);
  await noShow(c, now);
  await noShow(c, plus(now, DAY));
  const b = await booking(c);
  assert.deepEqual([b.status, b.autoReleaseAt.getTime()], ["NO_SHOW", plus(now, 7 * DAY).getTime()]);
  await assert.rejects(complete(c), refused("wrong_status"));
  await assert.rejects(sellerCancels(c, now), refused("wrong_status"));
  await sweep(c.g, { now: b.autoReleaseAt });
  assert.deepEqual(await sent(c), [2022]);
  await settled(c, { revenue: 250, commission: 125 });
});

test("the seller cancels, even at the last minute: the buyer gets everything back", { skip }, async () => {
  const c = await booked({ affiliate: true });
  await assert.rejects(sellerCancels(c, new Date(), "no"), refused("reason_needed"));
  // Not another seller, and not somebody else's buyer, even without the routes in front.
  const other = await booked();
  await assert.rejects(sellerCancels({ ...c, s: other.s }, new Date()), refused("not_found"));
  await assert.rejects(buyerCancels({ ...c, who: other.who }, new Date(), "refund"), refused("not_found"));
  await assert.rejects(complete({ ...c, s: other.s }), refused("not_found"));
  await assert.rejects(noShow({ ...c, s: other.s }), refused("not_found"));
  assert.deepEqual(await sellerCancels(c, plus(c.startAt, -MIN)), { outcome: "refund", refund: "done" });
  assert.deepEqual([(await booking(c)).status, (await refunds(c.orderId))[0].amountCents], ["CANCELED_BY_SELLER", 2500]);
  await settled(c, { seller: -103, revenue: 0 });
  await free(c);
  await assert.rejects(buyerCancels(c, plus(c.startAt, -MIN), "deposit_kept"), refused("wrong_status"));
});

test("both cancel at once: one of them does, and there's one refund at most", { skip }, async () => {
  const c = await booked(), now = plus(c.startAt, -50 * HOUR);
  const r = await Promise.allSettled([buyerCancels(c, now, "refund"), sellerCancels(c, now)]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal((await refunds(c.orderId)).length, 1);
  await settled(c, { seller: -103, revenue: 0 });
});

test("a cancel that Stripe doesn't answer is still a cancel, and the refund is finished once by the next try", { skip }, async () => {
  const c = await booked(), now = plus(c.startAt, -50 * HOUR);
  c.g.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw Object.assign(new Error("hang up"), { type: "StripeConnectionError" }); };
  assert.equal((await buyerCancels(c, now, "refund")).outcome, "refund");
  assert.equal((await booking(c)).status, "CANCELED_BY_BUYER");
  await free(c);
  c.g.fault = null;
  await buyerCancels(c, now, "refund");
  assert.deepEqual([(await refunds(c.orderId)).length, (await refunds(c.orderId))[0].status], [1, "SUCCEEDED"]);
  await settled(c, { seller: -103, revenue: 0 });
});

test("once it has started, the buyer can't cancel, and after it's done nobody can", { skip }, async () => {
  const c = await booked();
  await assert.rejects(buyerCancels(c, c.startAt, "deposit_kept"), refused("already_started"));
  await complete(c);
  await assert.rejects(buyerCancels(c, plus(c.startAt, -50 * HOUR), "refund"), refused("wrong_status"));
  await assert.rejects(sellerCancels(c, plus(c.startAt, 2 * HOUR)), refused("wrong_status"));
});

// ---- refunds by our team --------------------------------------------------------------

test("a full refund after both transfers: two charges, two refunds, both transfers taken back, only the card fees left", { skip }, async () => {
  const c = await finished({ affiliate: true });
  await sweep(c.g, { now: plus(c.paidAt, 7 * DAY) });
  assert.deepEqual(await sent(c), [2500, 5649]);
  const r = await giveBack(c.g, { orderId: c.orderId });
  assert.equal(r.preview.amountCents, 10_000);
  const rows = await refunds(c.orderId);
  assert.deepEqual(rows.map((x) => [x.amountCents, x.status]).sort((a, b) => a[0] - b[0]), [[2500, "SUCCEEDED"], [7500, "SUCCEEDED"]]);
  assert.equal(new Set(c.g.made("createRefund").map((x) => x.input.paymentIntentId)).size, 2);
  assert.equal((await reversals(c.sub)).reduce((n, x) => n + x.amountCents, 0), 8149);
  assert.equal((await order(c.orderId)).status, "REFUNDED");
  await settled(c, { seller: -(103 + 248), revenue: 0 });
});

test("a part refund after release comes from the balance first, and the rest later to the cent", { skip }, async () => {
  const c = await finished({ priceCents: 9999, depositBps: 3333, affiliate: true });
  await sweep(c.g, { now: plus(c.paidAt, 7 * DAY) });
  await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 7001 }] });
  const [deposit, bal] = (await db.marketPayment.findMany({ where: { orderId: c.orderId }, orderBy: { attempt: "asc" } }));
  assert.deepEqual([bal.refundedCents, deposit.refundedCents], [bal.totalCents, 7001 - bal.totalCents]);
  assert.equal((await booking(c)).status, "COMPLETED");
  await giveBack(c.g, { orderId: c.orderId });
  const fees = (await db.marketPayment.aggregate({ where: { orderId: c.orderId }, _sum: { processingFeeCents: true } }))._sum.processingFeeCents;
  await settled(c, { seller: -fees, revenue: 0 });
});

test("refunding a booking that waits for its balance closes the payment page, ends it and frees the time", { skip }, async () => {
  const c = await booked();
  await complete(c);
  await payPage(c, plus(c.startAt, 2 * HOUR));
  await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 2500 }] });
  assert.deepEqual([(await booking(c)).status, (await balances(c))[0].status], ["CANCELED_BY_BUYER", "EXPIRED"]);
  await assert.rejects(payPage(c, plus(c.startAt, 3 * HOUR)), refused("wrong_status"));
  await free(c);
  await expire(c, plus(c.startAt, 30 * DAY));
  assert.equal((await booking(c)).status, "CANCELED_BY_BUYER");
  await settled(c, { seller: -103, revenue: 0 });
});

test("no refund while the balance page can still be paid: Stripe didn't close it, so nothing is sent back", { skip }, async () => {
  const c = await booked();
  await complete(c);
  await payPage(c, plus(c.startAt, 2 * HOUR));
  const good = c.g.gw, down = async () => { throw new Error("no answer"); };
  c.g.gw = { ...good, expireCheckoutSession: down, retrieveCheckoutSession: down };
  await assert.rejects(giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 2500 }] }), (e) => e.code === "balance_open");
  assert.deepEqual([(await refunds(c.orderId)).length, c.g.made("createRefund").length, (await booking(c)).status], [0, 0, "AWAITING_BALANCE"]);
  c.g.gw = good;
  assert.equal((await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 2500 }] })).state, "done");
});

test("while a refund isn't finished, the booking can't be done, missed or canceled", { skip }, async () => {
  const c = await booked();
  c.g.fault = ({ name, when }) => { if (name === "createRefund" && when === "after") throw Object.assign(new Error("hang up"), { type: "StripeConnectionError" }); };
  const r = await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 500 }] });
  assert.equal(r.state, "waiting");
  await assert.rejects(complete(c), refused("refund_running"));
  await assert.rejects(noShow(c), refused("refund_running"));
  await assert.rejects(buyerCancels(c, new Date(), "refund"), refused("refund_running"));
  await assert.rejects(sellerCancels(c, new Date()), refused("refund_running"));
  assert.equal((await booking(c)).status, "CONFIRMED");
  c.g.fault = null;
  await sweep(c.g);
  assert.deepEqual(await complete(c), { status: "AWAITING_BALANCE" });
});

test("a late balance on a refunded booking can only go back to the buyer, and that closes the review", { skip }, async () => {
  const c = await booked();
  await complete(c);
  await payPage(c, plus(c.startAt, 2 * HOUR));
  await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 2500 }] });
  assert.equal((await part(c)).status, "REFUNDED");
  await payAtStripe(c, { evenIfEnded: true });
  assert.equal(await record(c, plus(c.startAt, 3 * HOUR)), "late");
  const hold = await db.marketPayoutHold.findFirstOrThrow({ where: { subOrderId: c.sub, releasedAt: null } });
  assert.match((await order(c.orderId)).reviewReason, /can't be paid for it, so refund the balance/);
  assert.match((await db.notification.findFirstOrThrow({ where: { userId: c.who.id, type: "MARKET_ORDER_LATE" } })).body, /already refunded.*look at your refund/);

  const html = await adminPage("[id]", { id: c.orderId });
  assert.match(html, /data-testid="refund-only"/);
  assert.doesNotMatch(html, />(Finish review|Release)<\/button>/, "only the refund is offered");
  // Letting the seller have it would leave the money with nobody.
  for (const body of [{ action: "finish_review", orderId: c.orderId }, { action: "release", holdId: hold.id }]) {
    const r = await api("admin/market/holds", { as: superAdmin, body: { ...body, note: "The seller did the work", confirmed: true } });
    assert.deepEqual([r.code, r.body.code], [409, "refund_owed"], body.action);
    assert.match(r.body.error, /Refund the balance from this page/);
  }
  // Part of it doesn't settle it.
  await giveBack(c.g, { orderId: c.orderId }, { lines: [{ lineId: c.line, cents: 1000 }] });
  assert.equal((await db.marketPayoutHold.findUniqueOrThrow({ where: { id: hold.id } })).releasedAt, null);
  assert.equal((await giveBack(c.g, { orderId: c.orderId })).state, "done");
  const o = await order(c.orderId);
  assert.ok((await db.marketPayoutHold.findUniqueOrThrow({ where: { id: hold.id } })).releasedAt);
  assert.deepEqual([o.reviewReason, o.status, (await balances(c))[0].refundedCents], [null, "REFUNDED", 7500]);
  const fees = (await db.marketPayment.aggregate({ where: { orderId: c.orderId }, _sum: { processingFeeCents: true } }))._sum.processingFeeCents;
  await settled(c, { seller: -fees, revenue: 0 });
  await sweep(c.g, { now: plus(c.startAt, 60 * DAY) });
  assert.deepEqual(await sent(c), []);
});

test("a late balance on a closed booking that wasn't refunded: the admin lets the seller have it, and both parts are paid out", { skip }, async () => {
  const c = await booked();
  await complete(c);
  const { balanceDueAt: due } = await booking(c);
  await payPage(c, plus(due, -HOUR));
  await expire(c, due);
  await payAtStripe(c, { evenIfEnded: true });
  assert.equal(await record(c, plus(due, HOUR)), "late");
  assert.match((await order(c.orderId)).reviewReason, /Decide whether the seller gets it/);
  assert.match(await adminPage("[id]", { id: c.orderId }), />Finish review<\/button>/);
  const r = await api("admin/market/holds", { as: superAdmin, body: { action: "finish_review", orderId: c.orderId, note: "The seller did the work", confirmed: true } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  await sweep(c.g, { now: plus(due, 30 * DAY) });
  assert.equal((await sent(c)).reduce((n, x) => n + x, 0), 8149);
  await settled(c, { revenue: 1500 });
});

// ---- the daily run ------------------------------------------------------------------------

test("payouts paused halfway: bookings still move, no money goes out, and it all goes once they're on again", { skip }, async () => {
  const c = await finished(), d = await booked();
  await complete(d);
  const { balanceDueAt: due } = await booking(d);
  await db.setting.upsert({ where: { key: "market.payoutsPaused" }, create: { key: "market.payoutsPaused", value: "1" }, update: { value: "1" } });
  const flags = base["@/lib/market/flags"].getMarketFlags;
  base["@/lib/market/flags"].getMarketFlags = async () => ({ enabled: false, stripeMode: "simulated", payoutsPaused: true });
  const later = plus(due, 30 * DAY);
  try {
    await expire(d, due);
    assert.equal((await booking(d)).status, "UNPAID_BALANCE");
    const r = await sweep(c.g, { now: later });
    assert.equal(r.paused, true);
    assert.deepEqual([...(await sent(c)), ...(await sent(d))], []);
  } finally {
    base["@/lib/market/flags"].getMarketFlags = flags;
    await db.setting.deleteMany({ where: { key: "market.payoutsPaused" } });
  }
  await sweep(c.g, { now: later });
  assert.deepEqual([await sent(c), await owed(c.sub)], [[2500, 5649], 0]);
});

test("a new seller's reserve is a share of what was really paid, not of the full price", { skip }, async () => {
  const policies = { "reserves.newSellerBps": "1000", "reserves.releaseDays": "90" };
  for (const [k, value] of Object.entries(policies)) await db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } });
  try {
    const own = (sellerId) => db.commercialTerms.create({ data: { scope: "SELLER", scopeRef: sellerId, version: 1, effectiveFrom: new Date("2026-01-01"), createdBy: "test", reserveBps: 1000, reserveReleaseDays: 90 } });
    const c = await booked({ seller: { tier: "NEW" }, prepareSeller: own });
    await noShow(c);
    await sweep(c.g, { now: (await booking(c)).autoReleaseAt });
    const r = await db.marketSellerReserve.findUniqueOrThrow({ where: { subOrderId: c.sub } });
    assert.deepEqual([r.heldCents, await sent(c), await owed(c.sub)], [202, [1820], 0]);
    await checkLedger(assert, c.orderId);
  } finally { await db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } }); }
});

test("Run now and the daily job both close overdue balances, and a problem there never stops payouts", { skip }, async () => {
  const past = async () => {
    const c = await booked();
    await complete(c);
    await db.booking.update({ where: { id: c.bookingId }, data: { balanceDueAt: new Date(Date.now() - MIN) } });
    return c;
  };
  const c = await past();
  const denied = await api("admin/market/payouts/run", { as: plainAdmin });
  assert.equal(denied.code, 403);
  const ran = await api("admin/market/payouts/run", { as: superAdmin });
  assert.equal(ran.code, 200, JSON.stringify(ran.body));
  assert.equal((await booking(c)).status, "UNPAID_BALANCE");
  assert.equal((await db.auditLog.findFirstOrThrow({ where: { resourceId: c.bookingId, action: "market.booking.balance_unpaid" } })).actorId ?? superAdmin.id, superAdmin.id);

  const d = await past();
  await payPage(d, plus((await booking(d)).startAt, 0)).catch(() => {});
  assert.equal(await quiet(() => life.trySweepBookings({ now: "not a date" })), null);
  assert.deepEqual((await expire(d, new Date())).more, false);
  assert.equal((await booking(d)).status, "UNPAID_BALANCE");
});

/** So a run with a small limit only finds the bookings of its own test. */
const parkOthers = () => db.booking.updateMany({ where: { status: "AWAITING_BALANCE" }, data: { balanceDueAt: new Date(Date.now() + 9e9) } });

test("a booking that can't be closed yet goes to the back, so with room for one the next one still gets its turn", { skip }, async () => {
  await parkOthers();
  const stuck = await booked(), next = await booked();
  for (const c of [stuck, next]) await complete(c);
  await db.marketOrder.update({ where: { id: stuck.orderId }, data: { reviewReason: "Stripe took a payment for this order, but it doesn't match, so the order isn't marked as paid. Wrong amount." } });
  // The stuck one is due first and was changed first.
  await db.booking.update({ where: { id: stuck.bookingId }, data: { balanceDueAt: new Date(Date.now() - DAY), updatedAt: new Date(Date.now() - DAY) } });
  await db.booking.update({ where: { id: next.bookingId }, data: { balanceDueAt: new Date(Date.now() - MIN), updatedAt: new Date(Date.now() - HOUR) } });
  const once = () => expire(next, new Date(), { limit: 1 });
  const first = await once();
  assert.deepEqual([first.checked, first.left, first.more], [1, 1, true]);
  assert.equal((await booking(stuck)).status, "AWAITING_BALANCE", "an admin has to look at its payment first");
  assert.equal((await once()).unpaid, 1);
  assert.equal((await booking(next)).status, "UNPAID_BALANCE");
});

test("a run that's out of time starts nothing and says so, and the next one does the work", { skip }, async () => {
  await parkOthers();
  const c = await finished(), d = await booked();
  await complete(d);
  const { balanceDueAt: due } = await booking(d), now = plus(due, 30 * DAY);
  assert.deepEqual(await expire(d, due, { budgetMs: -1 }), { checked: 0, unpaid: 0, paid: 0, left: 0, more: true });
  assert.equal((await booking(d)).status, "AWAITING_BALANCE");
  await db.setting.deleteMany({ where: { key: "market.payout.lastSweepAt" } });
  const r = await sweep(c.g, { now, budgetMs: -1 });
  assert.deepEqual([r.payoutsRan, r.paid, r.more, await sent(c)], [true, 0, true, []]);
  assert.equal(await db.setting.count({ where: { key: "market.payout.lastSweepAt" } }), 0, "tomorrow's run carries on");
  await sweep(c.g, { now });
  assert.deepEqual(await sent(c), [2500, 5649]);
});

const OVERDUE = "market.rules.bookingOverdueDays";
test("a booking nobody closed: admins hear about it once after three days, and it stays on their list until it has an outcome", { skip }, async () => {
  await db.setting.deleteMany({ where: { key: OVERDUE } });
  const overdue = loadServer("src/lib/market/booking-overdue.ts", base), views = loadServer("src/lib/market/order-views.ts", base);
  const c = await booked(), d = await booked();
  await noShow(d);
  const at = (ms) => plus(c.startAt, ms), before = [await booking(c), await part(c), await owed(c.sub)];
  const notices = (x) => db.notification.findMany({ where: { type: "MARKET_BOOKING_OVERDUE", link: "/admin/market/orders/" + x.orderId } });
  const run = (now, over = {}) => quiet(() => overdue.alertOverdueBookings({ now, limit: 500, ...over }));
  const listed = async (now) => (await views.loadAdminOrders({ view: "overdue", page: 1, now })).orders.some((o) => o.id === c.orderId);
  await run(at(3 * DAY - 1));
  assert.deepEqual([(await notices(c)).length, await listed(at(3 * DAY - 1))], [0, false]);
  assert.deepEqual(await run(at(3 * DAY), { budgetMs: -1 }), { alerted: 0, more: true });
  assert.equal((await notices(c)).length, 0, "out of time");

  mails.length = 0;
  await Promise.all([run(at(3 * DAY)), run(at(3 * DAY))]);
  await run(at(9 * DAY));
  const admins = await db.user.count({ where: { adminRole: { in: ["ADMIN", "SUPER_ADMIN"] } } }), told = await notices(c);
  assert.equal(told.length, admins, "each admin once");
  assert.doesNotMatch(JSON.stringify(told), /Hidden Lane|escrow|—/i);
  assert.equal((await notices(d)).length, 0, "that one has an outcome");
  await quiet(() => notify.sendPendingMarketNotifications({ orderId: c.orderId }));
  assert.equal(mails.length, 0, "it's only on the site");
  assert.deepEqual([await booking(c), await part(c), await owed(c.sub)], before, "nothing about the booking or its money changed");

  assert.equal(await listed(at(9 * DAY)), true, "still there after the notice");
  await db.setting.create({ data: { key: OVERDUE, value: "10" } });
  try { assert.equal(await listed(at(9 * DAY)), false, "the setting counts"); } finally { await db.setting.deleteMany({ where: { key: OVERDUE } }); }
  await complete(c, at(9 * DAY));
  assert.equal(await listed(at(9 * DAY)), false);

  // The real day has passed, so the daily job and the page find it by themselves.
  const e = await booked(), long = new Date(Date.now() - 4 * DAY);
  await db.booking.update({ where: { id: e.bookingId }, data: { startAt: long, endAt: plus(long, HOUR) } });
  assert.equal((await api("admin/market/payouts/run", { as: superAdmin })).code, 200);
  assert.equal((await notices(e)).length, admins);
  const seen = await api("admin/market/orders/index", { as: plainAdmin, method: "GET" });
  assert.ok(seen.body.overdueCount >= 1, JSON.stringify(seen.body).slice(0, 300));
  const html = await adminPage("index", { query: { view: "overdue" } });
  assert.match(html, new RegExp("Bookings with no outcome \\(\\d+\\).*" + e.orderId, "s"));
  assert.match(html, /Booked for /);
});

// ---- who may do what ----------------------------------------------------------------------

test("the routes: strangers and other sellers get a 404, staff can only mark it done", { skip }, async () => {
  const c = await booked(), stranger = await user(), other = await service();
  const staff = await user(), manager = await user();
  await db.sellerMember.createMany({ data: [{ sellerId: c.s.seller.id, userId: staff.id, role: "STAFF" }, { sellerId: c.s.seller.id, userId: manager.id, role: "MANAGER" }] });
  const mine = (path, as, body = {}) => api("market/bookings/[id]/" + path, { as, id: c.bookingId, body });
  const theirs = (path, as, body = {}) => api("market/seller/bookings/[id]/" + path, { as, id: c.bookingId, body });
  const CANCEL = { reason: "The van broke down" };
  for (const who of [stranger, other.owner, c.s.owner]) for (const path of ["pay-balance", "cancel", "confirm"]) assert.equal((await mine(path, who, path === "cancel" ? { expected: "refund" } : {})).code, 404, path);
  for (const who of [stranger, other.owner, c.who]) for (const path of ["complete", "no-show", "cancel"]) assert.equal((await theirs(path, who, path === "cancel" ? CANCEL : {})).code, 404, path);
  assert.equal((await mine("cancel", null, { expected: "refund" })).code, 401);
  assert.equal((await theirs("no-show", staff)).code, 403);
  assert.equal((await theirs("cancel", staff, CANCEL)).code, 403);
  assert.equal((await theirs("complete", staff)).code, 409, "allowed, but it hasn't started");
  assert.equal((await mine("cancel", c.who, {})).code, 400);
  assert.equal((await booking(c)).status, "CONFIRMED");
  await db.seller.update({ where: { id: c.s.seller.id }, data: { status: "SUSPENDED" } });
  const r = await theirs("cancel", manager, CANCEL);
  assert.equal(r.code, 200, "a suspended seller can still let a buyer go: " + JSON.stringify(r.body));
});

test("the route's own check: another buyer's booking, and one that isn't paid for, don't exist", { skip }, async () => {
  const { buyerBookingRequest } = loadServer("src/lib/market/booking-api.ts", base);
  const c = await booked(), other = await booked(), g = stripe(), s = await service(), who = await user();
  const unpaid = await start(s, who, g, c.startAt);
  const ask = async (as, id) => {
    site.session = as;
    const res = { code: 200, setHeader() {}, status(n) { this.code = n; return this; }, json() { return this; } };
    return [await buyerBookingRequest({ method: "POST", query: { id }, headers: {}, socket: {} }, res), res.code];
  };
  assert.deepEqual(await ask(other.who, c.bookingId), [null, 404]);
  assert.deepEqual(await ask(who, unpaid.bookingId), [null, 404]);
  const [mine, status] = await ask(c.who, c.bookingId);
  assert.deepEqual([mine.bookingId, mine.buyer.id, status], [c.bookingId, c.who.id, 200]);
});

test("there's no thread until the deposit is paid, for either side", { skip }, async () => {
  const g = stripe(), s = await service(), who = await user();
  const startAt = new Date(Math.floor(Date.now() / DAY) * DAY + 7 * DAY + 10 * HOUR);
  const { bookingId, orderId } = await start(s, who, g, startAt);
  const call = (as, method) => api("market/bookings/[id]/messages", { as, id: bookingId, method, body: { body: "hello" } });
  for (const as of [who, s.owner]) for (const m of ["GET", "POST"]) assert.equal((await call(as, m)).code, 404, m);
  assert.equal((await db.booking.findUniqueOrThrow({ where: { id: bookingId } })).conversationId, null);
  const o = await order(orderId), sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(g.store, { sessionId, transferGroup: o.transferGroup });
  await quiet(() => finalize(g.gw, sessionId));
  for (const as of [who, s.owner]) assert.equal((await call(as, "GET")).code, 200);
});

test("messages: only the two sides, the shop's name for all of them, and no text or address in a notice", { skip }, async () => {
  const c = await booked(), stranger = await user(), other = await service();
  const staff = await user(), manager = await user();
  await db.sellerMember.createMany({ data: [{ sellerId: c.s.seller.id, userId: staff.id, role: "STAFF" }, { sellerId: c.s.seller.id, userId: manager.id, role: "MANAGER" }] });
  const call = (as, method = "GET", body) => api("market/bookings/[id]/messages", { as, id: c.bookingId, method, body });
  const say = (as, text) => call(as, "POST", { body: text });
  for (const who of [stranger, other.owner, superAdmin]) for (const m of ["GET", "POST"]) assert.equal((await call(who, m, { body: "hi" })).code, 404);
  assert.equal((await call(null)).code, 401);
  assert.deepEqual((await call(c.who)).body, { messages: [], canSend: true });
  await Promise.all([say(c.who, "I'm at 12 Hidden Lane, second door"), say(manager, "See you then")]);
  assert.equal((await say(staff, "hi")).code, 403);
  assert.equal((await say(c.who, "   ")).code, 400);
  assert.equal((await say(c.who, "x".repeat(5001))).code, 400);
  const seen = (await call(staff)).body;
  assert.deepEqual([seen.canSend, seen.messages.length], [false, 2]);
  assert.deepEqual((await call(c.who)).body.messages.map((m) => [m.from, m.ours]).sort(), [[c.s.seller.displayName, false], ["Test", true]].sort());
  // One conversation, with nobody in its list, so the general messages pages can't open or reuse it.
  const { conversationId } = await booking(c);
  assert.equal(await db.directMessage.count({ where: { conversationId } }), 2);
  assert.equal(await db.conversationParticipant.count({ where: { conversationId } }), 0);
  assert.equal((await api("network/messages/[id]", { as: c.who, id: conversationId, method: "GET" })).code, 403);
  await say(c.who, "And again");
  const notices = await db.notification.findMany({ where: { type: "MARKET_BOOKING_MESSAGE", userId: { in: [c.who.id, c.s.owner.id, manager.id, staff.id] } } });
  assert.deepEqual(notices.map((n) => n.userId).sort(), [c.who.id, c.s.owner.id, manager.id].sort(), "one waiting notice each, staff none");
  assert.doesNotMatch(JSON.stringify(notices), /Hidden Lane|See you then/);
  // Gone from the team, gone from the thread.
  await db.sellerMember.deleteMany({ where: { userId: manager.id } });
  assert.equal((await call(manager)).code, 404);
});

// ---- pages and emails ------------------------------------------------------------------------

async function page(file, { as, id, query = {} }) {
  site.session = as;
  const mod = loadServer("src/pages/account/" + file, base);
  const params = id ? { id } : {};
  const r = await quiet(() => mod.getServerSideProps({ req: { headers: {}, cookies: {} }, res: { setHeader() {} }, params, query: { ...params, ...query }, resolvedUrl: "/x" }));
  return { ...r, html: r.props ? renderToStaticMarkup(React.createElement(mod.default, JSON.parse(JSON.stringify(r.props)))) : null };
}
const WORDS = /escrow|—|platform fee/i;

test("the pages offer what can be done now, and say what happened", { skip }, async () => {
  const c = await booked();
  const mine = async (query) => (await page("bookings/[id].tsx", { as: c.who, id: c.bookingId, query })).html;
  const list = async (as = c.s.owner, query = {}) => (await page("seller/bookings.tsx", { as, query }));
  let html = await mine();
  assert.match(html, /data-testid="cancel-booking"/);
  assert.match(html, /data-testid="booking-thread"/);
  assert.doesNotMatch(html, /pay-balance|confirm-done/);
  html = (await list()).html;
  assert.match(html, /seller-cancel-booking/);
  assert.doesNotMatch(html, /complete-booking|data-testid="no-show"|booking-thread/);
  const staff = await user();
  await db.sellerMember.create({ data: { sellerId: c.s.seller.id, userId: staff.id, role: "STAFF" } });
  assert.doesNotMatch((await list(staff)).html, /seller-cancel-booking/);

  // The day has passed and nobody said how it went: it stays on the open list.
  const yesterday = new Date(Date.now() - DAY);
  await db.booking.update({ where: { id: c.bookingId }, data: { startAt: yesterday, endAt: plus(yesterday, HOUR) } });
  html = (await list()).html;
  assert.match(html, /complete-booking/);
  assert.match(html, /data-testid="no-show"/);
  assert.doesNotMatch(await mine(), /cancel-booking/);
  await complete(c, new Date());
  html = await mine();
  assert.match(html, /Your balance is due/);
  assert.match(html, /pay-balance[^>]*>Pay the balance, \$75\.00/);
  assert.doesNotMatch(html, WORDS);
  assert.match((await list()).html, /The buyer has until/);

  await payPage(c, new Date());
  await payAtStripe(c);
  html = await mine({ checkout: "success" });
  assert.match(html, /Your balance is paid/, "coming back records it, with no webhook");
  assert.match(html, /confirm-done/);
  assert.equal((await booking(c)).status, "COMPLETED");
  html = (await list(c.s.owner, { view: "all" })).html;
  assert.match(html, /Your payout wait ends on/);
  assert.doesNotMatch(html, WORDS);

  const one = await list(c.s.owner, { sellerId: c.s.seller.id, booking: c.bookingId });
  assert.match(one.html, /booking-thread/);
  const other = await service();
  assert.equal((await list(other.owner, { booking: c.bookingId })).notFound, true);
  assert.equal((await page("bookings/[id].tsx", { as: other.owner, id: c.bookingId })).notFound, true);

  const d = await booked();
  await buyerCancels(d, new Date(), "refund");
  html = (await page("bookings/[id].tsx", { as: d.who, id: d.bookingId })).html;
  assert.match(html, /You canceled this booking/);
  assert.match(html, /sent your deposit back/);
  const e = await booked();
  await buyerCancels(e, plus(e.startAt, -HOUR), "deposit_kept");
  assert.match((await page("bookings/[id].tsx", { as: e.who, id: e.bookingId })).html, /keeps your deposit/);
});

test("every email about these goes out once, to the right person, without the address", { skip }, async () => {
  const c = await booked();
  mails.length = 0;
  await sellerCancels(c, new Date());
  await quiet(() => notify.sendPendingMarketNotifications({ orderId: c.orderId }));
  const mine = mails.filter((m) => m.to === c.who.email && /canceled/i.test(m.subject)), theirs = mails.filter((m) => m.to === c.s.owner.email && /canceled/i.test(m.subject));
  assert.deepEqual([mine.length, theirs.length], [1, 1], JSON.stringify(mails.map((m) => [m.to, m.subject])));
  assert.match(mine[0].html, /\$25\.00/);
  for (const m of mails) {
    assert.doesNotMatch(JSON.stringify(m), /Hidden Lane|escrow|—/i);
  }
  assert.doesNotMatch(JSON.stringify(theirs), new RegExp(c.who.email.replace(/\./g, "\\.")));
});
