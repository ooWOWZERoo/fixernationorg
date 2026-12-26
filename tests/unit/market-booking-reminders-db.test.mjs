// Booking reminders and the morning-after question (SP-M4d) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, mails, stubs, terms } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, api, base, db, finalize, giveBack, order, plainAdmin, prepare, quiet, rnd, shop, sim, site, skip, stripe, user } from "./_market-money.mjs";

const HOUR = 3_600_000, NY = "America/New_York", HOURS = "market.rules.bookingReminderHours";
const ADDRESS = { line1: "12 Hidden Lane", line2: "", city: "Carlisle", state: "PA", zip: "17013", county: "" };
const SECRET = /Hidden Lane|Carlisle|17013|escrow|\u2014/i;
let checkout, life, reminders, moderation, open = true, mailDown = false, day = 30;
const plus = (at, ms) => new Date(at.getTime() + ms);
/** Bookings of other files, and of the test before, aren't part of this one. */
const park = () => db.booking.updateMany({ where: { status: "CONFIRMED" }, data: { status: "NO_SHOW" } });

before(async () => {
  await prepare();
  if (skip) return;
  for (const [name, value] of Object.entries({ cancelFreeHours: "48", serviceReleaseDays: "7", balanceDueDays: "7", reservationMinutes: "30" })) await db.setting.upsert({ where: { key: "market.rules." + name }, create: { key: "market.rules." + name, value }, update: { value } });
  await db.setting.deleteMany({ where: { key: HOURS } });
  base["@/lib/market/flags"] = { ...base["@/lib/market/flags"], isBookingEnabled: async () => open };
  base["@/lib/email"] = { ...stubs["@/lib/email"], sendTransactionalEmail: async (m) => { if (mailDown) throw new Error("down"); mails.push(m); }, sendEmail: async () => {} };
  checkout = loadServer("src/lib/market/booking-checkout.ts", base);
  life = loadServer("src/lib/market/booking-lifecycle.ts", base);
  reminders = loadServer("src/lib/market/booking-reminders.ts", base);
  moderation = loadServer("src/lib/market/moderation.ts", base);
});
after(async () => {
  if (!skip) await park();
  await disconnect();
});

/** A paid booking on a day of its own, with a manager and a staff member on the seller's team. */
async function booked({ depositBps = 2500, startAt, timezone } = {}) {
  const g = stripe(), s = await shop(), [who, manager, staff] = [await user(), await user(), await user()];
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone: "UTC", tier: "TRUSTED" } });
  await db.sellerMember.createMany({ data: [{ sellerId: s.seller.id, userId: manager.id, role: "MANAGER" }, { sellerId: s.seller.id, userId: staff.id, role: "STAFF" }] });
  const category = await db.marketCategory.create({ data: { slug: "sv-" + rnd(), name: "Services", taxCode: "txcd_99999999" } });
  const territory = await db.territory.create({ data: { name: "Area " + rnd(), scope: "STATE", state: "PA" } });
  const listing = await db.marketListing.create({
    data: {
      sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Visit " + rnd(), slug: "v-" + rnd(), description: "x", categoryId: category.id, priceCents: 10_000,
      variants: { create: { label: "Default" } }, serviceDetail: { create: { durationMinutes: 60, depositBps, leadTimeHours: 0 } }, territories: { create: { territoryId: territory.id } },
    },
  });
  await db.availabilityRule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ sellerId: s.seller.id, weekday, startMinute: 540, endMinute: 1020 })) });
  const at = new Date(Math.floor(Date.now() / DAY) * DAY + (day += 3) * DAY + 10 * HOUR);
  const by = { actor: { id: who.id, email: who.email }, ip: "1.2.3.4" };
  const r = await quiet(() => checkout.startBookingCheckout(
    { listingId: listing.id, startAt: at, address: ADDRESS, promoCode: null, expectedPriceCents: 10_000, expectedDepositCents: depositBps, terms, buyer: { id: who.id, email: who.email }, by, userAgent: "test" },
    { gateway: g.gw, automaticTax: false },
  ));
  const o = await order(r.orderId), sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(g.store, { sessionId, transferGroup: o.transferGroup });
  assert.equal((await quiet(() => finalize(g.gw, sessionId))).state, "paid");
  site.gw = g.gw;
  if (startAt) await db.booking.update({ where: { id: r.bookingId }, data: { startAt, endAt: plus(startAt, HOUR), timezone } });
  return { g, s, who, manager, staff, by, listing, startAt: startAt ?? at, bookingId: r.bookingId, orderId: r.orderId, sub: o.subOrders[0].id, line: o.subOrders[0].lines[0].id };
}
const run = (now, over = {}) => quiet(() => reminders.remindAboutBookings({ now, ...over }));
const notices = (c, event) => db.notification.findMany({ where: { type: "MARKET_BOOKING_" + event, link: { contains: c.bookingId } } });
const saved = (c, event) => db.marketNotification.findMany({ where: { orderId: c.orderId, kind: { endsWith: "_" + event } } });
const people = (rows) => rows.map((r) => r.userId).sort();
const cancel = (c, now) => quiet(() => life.cancelBooking({ bookingId: c.bookingId, who: { side: "BUYER", buyerId: c.who.id }, reason: null, expected: "deposit_kept", by: c.by, now }, async () => c.g.gw));

test("24 hours before: the buyer, the owner and the managers hear about it once, without the address", { skip }, async () => {
  await park();
  const c = await booked();
  assert.equal((await run(plus(c.startAt, -24 * HOUR - 1))).reminded, 0, "a millisecond early");
  mails.length = 0;
  const runs = await Promise.all([1, 2, 3, 4].map(() => run(plus(c.startAt, -24 * HOUR))));
  assert.equal(runs.reduce((n, r) => n + r.reminded, 0), 1, "one of the runs does it");
  assert.equal((await run(plus(c.startAt, -HOUR))).reminded, 0);
  const told = await notices(c, "UPCOMING");
  assert.deepEqual(people(told), [c.who.id, c.s.owner.id, c.manager.id].sort());
  assert.deepEqual(mails.map((m) => m.to).sort(), [c.who.email, c.s.owner.email, c.manager.email].sort());
  assert.ok(told.every((n) => n.body.includes("10:00 AM to 11:00 AM, GMT")), told[0].body);
  assert.doesNotMatch(JSON.stringify([told, mails]), SECRET);
  assert.ok(mails.find((m) => m.to === c.who.email).html.includes("/account/bookings/" + c.bookingId));
  assert.match(mails.find((m) => m.to === c.manager.email).html, /you manage this shop/);
  assert.match(mails.find((m) => m.to === c.s.owner.email).html, /you own this shop/);
});

test("a missed run is made up for until the booking starts, and never after", { skip }, async () => {
  await park();
  const c = await booked(), d = await booked();
  assert.equal((await run(plus(c.startAt, -1))).reminded, 1);
  assert.equal((await run(d.startAt)).reminded, 0);
  assert.equal((await notices(d, "UPCOMING")).length, 0);
});

test("the number of hours is a setting", { skip }, async () => {
  await park();
  const c = await booked();
  await db.setting.create({ data: { key: HOURS, value: "2" } });
  try {
    assert.equal((await run(plus(c.startAt, -2 * HOUR - 1))).reminded, 0);
    assert.equal((await run(plus(c.startAt, -2 * HOUR))).reminded, 1);
  } finally { await db.setting.deleteMany({ where: { key: HOURS } }); }
});

test("a canceled or refunded booking gets neither, and one whose refund is still running waits", { skip }, async () => {
  await park();
  const c = await booked(), d = await booked(), e = await booked();
  const soon = plus(c.startAt, -HOUR);
  await cancel(c, soon);
  await giveBack(d.g, d, { lines: [{ lineId: d.line, cents: 2500 }] });
  assert.equal((await db.marketSubOrder.findUniqueOrThrow({ where: { id: d.sub } })).status, "REFUNDED");
  for (const x of [c, d]) for (const at of [plus(x.startAt, -HOUR), plus(x.startAt, 3 * DAY)]) await run(at);
  for (const x of [c, d]) assert.deepEqual([(await notices(x, "UPCOMING")).length, (await notices(x, "OUTCOME_NEEDED")).length], [0, 0]);
  const row = await db.marketRefund.findFirstOrThrow({ where: { orderId: d.orderId } });
  const { id: _id, ...copy } = row;
  const pending = await db.marketRefund.create({ data: { ...copy, id: "mrf_" + rnd(), orderId: e.orderId, nonce: "n-" + rnd(), status: "PENDING", stripeRefundId: null, settledAt: null } });
  assert.equal((await run(plus(e.startAt, -HOUR))).reminded, 0);
  await db.marketRefund.update({ where: { id: pending.id }, data: { status: "FAILED", settledAt: new Date() } });
  assert.equal((await run(plus(e.startAt, -HOUR))).reminded, 1);
});

test("a booking canceled while the run is going isn't reminded", { skip }, async () => {
  await park();
  const c = await booked(), now = plus(c.startAt, -HOUR);
  const findMany = async (a) => { const rows = await db.booking.findMany(a); if (rows.some((r) => r.id === c.bookingId)) await cancel(c, now); return rows; };
  const slow = new Proxy(db, { get: (t, k) => (k === "booking" ? new Proxy(t.booking, { get: (m, p) => (p === "findMany" ? findMany : m[p]) }) : t[k]) });
  const racing = loadServer("src/lib/market/booking-reminders.ts", { ...base, "@/lib/db": { db: slow } });
  const r = await quiet(() => racing.remindAboutBookings({ now }));
  assert.equal((await db.booking.findUniqueOrThrow({ where: { id: c.bookingId } })).status, "CANCELED_BY_BUYER");
  assert.deepEqual([r.reminded, r.failed, (await notices(c, "UPCOMING")).length], [0, 0, 0]);
});

test("an email that's late is only sent while it's true, and only to people still on the team", { skip }, async () => {
  await park();
  const c = await booked(), d = await booked();
  mailDown = true;
  try { for (const x of [c, d]) assert.equal((await run(plus(x.startAt, -24 * HOUR))).reminded, 1); } finally { mailDown = false; }
  await cancel(c, plus(c.startAt, -HOUR));
  await db.sellerMember.deleteMany({ where: { userId: d.manager.id } });
  await db.marketNotification.updateMany({ where: { sentAt: null }, data: { nextAttemptAt: new Date(0) } });
  mails.length = 0;
  await run(plus(d.startAt, -2 * HOUR));
  assert.deepEqual(mails.filter((m) => /coming up/.test(m.subject)).map((m) => m.to).sort(), [d.who.email, d.s.owner.email].sort());
  const rows = [...(await saved(c, "UPCOMING")), ...(await saved(d, "UPCOMING"))];
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.sentAt), "none is tried again");
  assert.equal(rows.filter((r) => r.lastError === "not_needed").length, 4);
});

test("the morning after, the seller's side is asked once, at 9:00 on their clock, also when the clocks change", { skip }, async () => {
  await park();
  // Saturday 3 PM in New York. The clocks go forward that night, so 9:00 on Sunday is 13:00 UTC and not 14:00.
  const c = await booked({ startAt: new Date("2027-03-13T20:00:00Z"), timezone: NY });
  const nine = new Date("2027-03-14T13:00:00Z");
  assert.equal((await run(plus(nine, -1))).asked, 0);
  mails.length = 0;
  const runs = await Promise.all([run(nine), run(nine), run(nine)]);
  assert.equal(runs.reduce((n, r) => n + r.asked, 0), 1);
  assert.equal((await run(plus(nine, 5 * DAY))).asked, 0, "never again");
  const told = await notices(c, "OUTCOME_NEEDED");
  assert.deepEqual(people(told), [c.s.owner.id, c.manager.id].sort(), "not the buyer, not staff");
  assert.deepEqual(mails.map((m) => m.to).sort(), [c.s.owner.email, c.manager.email].sort());
  assert.match(told[0].title, /Did this happen/);
  assert.doesNotMatch(JSON.stringify([told, mails]), SECRET);
  assert.equal((await db.booking.findUniqueOrThrow({ where: { id: c.bookingId } })).status, "CONFIRMED");
});

test("nobody is asked about a booking that has an outcome", { skip }, async () => {
  await park();
  const c = await booked();
  await quiet(() => life.completeBooking({ bookingId: c.bookingId, sellerId: c.s.seller.id, by: c.by, now: plus(c.startAt, HOUR) }));
  assert.equal((await run(plus(c.startAt, 2 * DAY))).asked, 0);
  assert.equal((await notices(c, "OUTCOME_NEEDED")).length, 0);
});

test("a run that's out of time or over its limit says so, and the next one carries on", { skip }, async () => {
  await park();
  const c = await booked(), d = await booked();
  const now = plus(d.startAt, 3 * DAY);
  assert.deepEqual(await run(now, { budgetMs: -1 }), { off: false, reminded: 0, asked: 0, failed: 0, more: true });
  const first = await run(now, { limit: 1 });
  assert.deepEqual([first.asked, first.more, (await notices(c, "OUTCOME_NEEDED")).length], [1, true, 2], "oldest first");
  assert.deepEqual((({ asked, more }) => [asked, more])(await run(now, { limit: 1 })), [1, false]);
});

test("nothing goes out while bookings are off. Run now is for admins and is recorded", { skip }, async () => {
  await park();
  const c = await booked({ startAt: new Date(Date.now() + 5 * HOUR), timezone: "UTC" });
  open = false;
  try { assert.deepEqual(await run(new Date()), { off: true, reminded: 0, asked: 0, failed: 0, more: false }); } finally { open = true; }
  assert.equal((await saved(c, "UPCOMING")).length, 0);
  assert.ok([401, 403].includes((await api("admin/market/bookings/remind", { as: c.who })).code));
  assert.equal((await api("admin/market/bookings/remind", { as: plainAdmin, method: "GET" })).code, 405);
  const r = await api("admin/market/bookings/remind", { as: plainAdmin });
  assert.deepEqual([r.code, r.body.reminded], [200, 1], JSON.stringify(r.body));
  assert.ok(await db.auditLog.findFirst({ where: { action: "market.booking.reminders_run" } }));
});

test("the hourly job sends them, also when its cases fail, and needs the secret", { skip }, async () => {
  await park();
  const c = await booked({ startAt: new Date(Date.now() + 5 * HOUR), timezone: "UTC" });
  let casesFail = true;
  const over = { ...base, "@/lib/market/case-decisions": { resumeDecisions: async () => { if (casesFail) throw new Error("cases broke"); return { settled: 0, failed: 0 }; } } };
  const handler = loadServer("src/pages/api/cron.ts", over).default;
  const before = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-only";
  const call = async (token) => {
    const res = { code: 200, setHeader() {}, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } };
    await quiet(() => handler({ method: "GET", query: { job: "market-cases" }, headers: { authorization: "Bearer " + token } }, res));
    return res;
  };
  try {
    assert.equal((await call("wrong")).code, 401);
    assert.equal((await notices(c, "UPCOMING")).length, 0);
    assert.equal((await call("test-only")).code, 500, "the cases' failure still shows");
    assert.equal((await notices(c, "UPCOMING")).length, 3);
    casesFail = false;
    const r = await call("test-only");
    assert.equal(r.code, 200);
    assert.match(r.body.message, /bookings: 0 reminded, 0 sellers asked/);
  } finally {
    if (before === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = before;
  }
});

test("a deposit that can't be charged stops a listing at submit, approval and reinstatement, and live ones are listed", { skip }, async () => {
  const c = await booked(), id = c.listing.id, by = { actor: { id: plainAdmin.id, email: plainAdmin.email }, ip: null };
  const seller = await db.seller.findUniqueOrThrow({ where: { id: c.s.seller.id } });
  const listings = loadServer("src/lib/market/seller-listings.ts", base);
  const who = { ctx: { userId: c.s.owner.id, email: c.s.owner.email, role: "OWNER", seller }, ip: null };
  const deposit = (depositBps) => db.serviceListingDetail.update({ where: { listingId: id }, data: { depositBps } });
  const status = (s, more = {}) => db.marketListing.update({ where: { id }, data: { status: s, ...more } });
  const listed = async () => (await moderation.listDepositAttention(2)).find((r) => r.listingId === id);
  assert.equal(await listed(), undefined);
  await deposit(0);
  const row = await listed();
  assert.match(row.problem, /at least 50 cents/);
  assert.equal((await db.marketListing.findUniqueOrThrow({ where: { id } })).status, "APPROVED", "it's only listed");
  const seen = await api("admin/market/moderation/index", { as: plainAdmin, method: "GET" });
  assert.ok(seen.body.depositAttention.some((r) => r.listingId === id));
  const page = loadServer("src/pages/admin/market/moderation/index.tsx", { ...base, "next/router": { useRouter: () => ({ query: {} }) }, "@/components/layout/AdminLayout": { AdminLayout: ({ children }) => children } });
  const html = renderToStaticMarkup(React.createElement(page.DepositAttentionList, { rows: [row], onOpen() {} }));
  assert.ok(html.includes(c.listing.title) && html.includes("at least 50 cents"));
  assert.equal(renderToStaticMarkup(React.createElement(page.DepositAttentionList, { rows: [], onOpen() {} })), "");

  const DEPOSIT = /at least 50 cents/;
  await status("DRAFT");
  assert.match((await listings.submitListing(who, id)).problems.join(), DEPOSIT);
  await status("PENDING_REVIEW");
  assert.match((await moderation.approveListing(by, plainAdmin.id, id)).problems.join(), DEPOSIT);
  await status("UNPUBLISHED", { unpublishedBy: "ADMIN" });
  assert.match((await moderation.reinstateListing(by, id)).problems.join(), DEPOSIT);
  await deposit(2500);
  assert.doesNotMatch(((await quiet(() => moderation.reinstateListing(by, id))).problems ?? []).join(), /deposit/i);
});
