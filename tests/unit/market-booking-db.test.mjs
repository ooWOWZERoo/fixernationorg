// Seller hours, open slots and holding a slot (SP-M4a) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
// Needs the constraints in the M4a migration. `db push` leaves them out, so this file adds them from the migration.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connect, db, disconnect, quiet, rnd, shop, skip, stubs, user } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const FLAGS = ["market.enabled", "market.bookingEnabled"];
const SQL = fs.readFileSync(new URL("../../prisma/migrations/20270104_market_m4a_booking/migration.sql", import.meta.url), "utf8");
const constraint = (name) => SQL.match(new RegExp('ALTER TABLE "\\w+" ADD CONSTRAINT "' + name + '"[^;]+;'))[0];
const OURS = ["AvailabilityRule_hours", "AvailabilityException_hours", "Booking_times", "Booking_amounts", "Booking_hold_has_end", "Booking_one_at_a_time"];
const ADDRESS = { line1: "12 Hidden Lane", line2: null, city: "Carlisle", state: "PA", zip: "17013", county: null };
const site = { session: null };
let base, b, saved, savedEnv;

before(async () => {
  await connect();
  if (skip) return;
  // The real switches and the real rate limit, read from the database.
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
  };
  b = loadServer("src/lib/market/bookings.ts", base);
  savedEnv = [process.env.VERCEL_ENV, process.env.FNO_MARKET_PROD_UNLOCK];
  saved = await db.setting.findMany({ where: { key: { in: FLAGS } } });
  await flags({});
  await db.setting.upsert({ where: { key: "market.rules.cancelFreeHours" }, create: { key: "market.rules.cancelFreeHours", value: "48" }, update: { value: "48" } });
  const have = (await db.$queryRaw`SELECT conname FROM pg_constraint WHERE conname = ANY(${OURS})`).map((r) => r.conname);
  if (have.length < OURS.length) await db.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS btree_gist");
  for (const name of OURS) if (!have.includes(name)) await db.$executeRawUnsafe(constraint(name));
});
after(async () => {
  if (!skip) {
    env(...savedEnv);
    await db.setting.deleteMany({ where: { key: { in: FLAGS } } });
    if (saved.length > 0) await db.setting.createMany({ data: saved });
  }
  await disconnect();
});

function env(vercel, unlock) {
  for (const [k, v] of [["VERCEL_ENV", vercel], ["FNO_MARKET_PROD_UNLOCK", unlock]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
}
async function flags({ on = true, booking = true }) {
  for (const [key, v] of [["market.enabled", on], ["market.bookingEnabled", booking]]) await db.setting.upsert({ where: { key }, create: { key, value: v ? "1" : "0" }, update: { value: v ? "1" : "0" } });
}

/** A shop open 9 to 5 every day, UTC unless told otherwise, with one hour-long service. */
async function service({ timezone = "UTC", rules = [[540, 1020]], detail = {}, listing = {} } = {}) {
  const s = await shop();
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone } });
  const category = await db.marketCategory.create({ data: { slug: "sv-" + rnd(), name: "Services", taxCode: "txcd_99999999" } });
  const l = await db.marketListing.create({
    data: {
      sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Visit " + rnd(), slug: "v-" + rnd(), description: "x", categoryId: category.id, priceCents: 10_000,
      variants: { create: { label: "Default" } }, serviceDetail: { create: { durationMinutes: 60, depositBps: 2500, leadTimeHours: 0, ...detail } }, ...listing,
    },
  });
  for (const [startMinute, endMinute] of rules) await db.availabilityRule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ sellerId: s.seller.id, weekday, startMinute, endMinute })) });
  return { ...s, seller: { ...s.seller, timezone }, listingId: l.id, categoryId: category.id };
}
/** Midnight UTC a week from now, plus some hours. */
const soon = (hours) => new Date(Math.floor(Date.now() / DAY) * DAY + 7 * DAY + hours * HOUR);

/** An unpaid order for one visit. `payment` adds one with that status. */
async function orderFor(client, s, buyerId, { payment } = {}) {
  const o = await client.marketOrder.create({
    data: {
      buyerId, subtotalCents: 10_000, shippingCents: 0, totalCents: 10_000, transferGroup: "mkt_" + rnd() + rnd(), expiresAt: new Date(Date.now() + HOUR),
      subOrders: { create: { sellerId: s.seller.id, itemsCents: 10_000, shippingCents: 0, platformFeeCents: 1500, sellerNetCents: 8500, lines: { create: { listingId: s.listingId, titleSnapshot: "Visit", type: "SERVICE", quantity: 1, unitPriceCents: 10_000, grossCents: 10_000, platformFeeCents: 1500, termsSnapshot: {}, termsHash: "x" } } } },
      ...(payment ? { payments: { create: { kind: "DEPOSIT", attempt: 1, status: payment, amountCents: 2500, totalCents: 2500, expiresAt: new Date(Date.now() + HOUR) } } } : {}),
    },
    include: { subOrders: { include: { lines: true } } },
  });
  return { orderId: o.id, lineId: o.subOrders[0].lines[0].id };
}
/** What SP-M4b's checkout will do: save the order and hold the time, together. */
const book = (s, buyer, startAt, over = {}) =>
  db.$transaction(async (tx) => {
    const { payment, now = new Date(), ...rest } = over;
    const { lineId } = await orderFor(tx, s, buyer.id, { payment });
    return b.holdSlot(tx, { orderLineId: lineId, startAt, serviceAddress: ADDRESS, depositCents: 2500, holdExpiresAt: new Date(now.getTime() + 30 * 60_000), by: { actor: { id: buyer.id, email: buyer.email }, ip: "1.2.3.4" }, now, ...rest });
  }, { timeout: 30_000, maxWait: 30_000 });
const refused = (code) => (err) => { assert.equal(err.code, code, String(err)); return true; };
const active = (s) => db.booking.count({ where: { sellerId: s.seller.id, status: { in: ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE"] } } });

async function api(route, { as = null, id, method = "GET", body, query = {}, ip = "10.0.0." + rnd() } = {}) {
  site.session = as;
  const handler = loadServer("src/pages/api/market/" + route + ".ts", base).default;
  const res = { code: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(x) { this.body = JSON.parse(JSON.stringify(x)); return this; } };
  await quiet(() => handler({ method, query: { ...(id ? { id } : {}), ...query }, body, headers: { "x-forwarded-for": ip }, socket: {} }, res));
  return res;
}
const SLOTS = "listings/[id]/slots";
const RULES = "seller/availability/rules/index", RULE = "seller/availability/rules/[id]", DATES = "seller/availability/exceptions/index", DATE = "seller/availability/exceptions/[id]";

// ---- the database ------------------------------------------------------------

test("the database refuses an overlap, allows back to back, and ignores bookings that don't take time", { skip }, async () => {
  const s = await service(), other = await service(), buyer = await user();
  const put = async (shopOf, from, to, status = "CONFIRMED", over = {}) => {
    const { lineId } = await orderFor(db, shopOf, buyer.id);
    return db.booking.create({ data: { orderLineId: lineId, listingId: shopOf.listingId, sellerId: shopOf.seller.id, buyerId: buyer.id, status, startAt: soon(from), endAt: soon(to), timezone: "UTC", serviceAddress: ADDRESS, priceCents: 10_000, depositCents: 2500, balanceCents: 7500, cancelFreeHours: 48, holdExpiresAt: soon(0), ...over } });
  };
  const first = await put(s, 10, 11);
  for (const status of ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE"]) await assert.rejects(put(s, 10.5, 11.5, status), /Booking_one_at_a_time/, status);
  await assert.rejects(put(s, 9, 12), /Booking_one_at_a_time/);
  await put(s, 11, 12);
  await put(s, 9, 10);
  await put(other, 10, 11);
  await put(s, 10, 11, "EXPIRED");
  await db.booking.update({ where: { id: first.id }, data: { status: "CANCELED_BY_BUYER" } });
  await put(s, 10, 11);
  await assert.rejects(db.booking.update({ where: { id: first.id }, data: { status: "CONFIRMED" } }), /Booking_one_at_a_time/);

  await assert.rejects(put(s, 14, 14), /Booking_times/);
  await assert.rejects(put(s, 14, 15, "CONFIRMED", { depositCents: 1 }), /Booking_amounts/);
  await assert.rejects(put(s, 14, 15, "PENDING_PAYMENT", { holdExpiresAt: null }), /Booking_hold_has_end/);
  const rule = (d) => db.availabilityRule.create({ data: { sellerId: s.seller.id, weekday: 1, startMinute: 0, endMinute: 60, ...d } });
  for (const d of [{ weekday: 7 }, { startMinute: 60 }, { endMinute: 1441 }, { startMinute: -1 }]) await assert.rejects(rule(d), /AvailabilityRule_hours/);
  const date = (d) => db.availabilityException.create({ data: { sellerId: s.seller.id, date: new Date("2027-05-01"), ...d } });
  for (const d of [{ closed: true, startMinute: 1 }, { closed: false }, { closed: false, startMinute: 1 }, { closed: false, startMinute: 5, endMinute: 5 }]) await assert.rejects(date(d), /AvailabilityException_hours/);
});

test("20 buyers saving the same time with no lock at all: the constraint lets one in", { skip }, async () => {
  const s = await service(), buyer = await user();
  const lines = await Promise.all(Array.from({ length: 20 }, () => orderFor(db, s, buyer.id)));
  // They can also deadlock on each other here, which Postgres only looks for after a second. That's what the lock avoids.
  const save = (data) => db.$transaction(async (tx) => { await tx.$executeRaw`SET LOCAL deadlock_timeout = '20ms'`; return tx.booking.create({ data }); }, { timeout: 30_000, maxWait: 30_000 });
  const r = await Promise.allSettled(lines.map(({ lineId }) => save({ orderLineId: lineId, listingId: s.listingId, sellerId: s.seller.id, buyerId: buyer.id, startAt: soon(10), endAt: soon(11), timezone: "UTC", serviceAddress: ADDRESS, priceCents: 10_000, depositCents: 2500, balanceCents: 7500, cancelFreeHours: 48, holdExpiresAt: soon(0) })));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(await active(s), 1);
});

test("20 buyers racing for one time through holdSlot: one wins, the rest are told, and their orders are undone", { skip }, async () => {
  const s = await service();
  const buyers = await Promise.all(Array.from({ length: 20 }, user));
  const r = await Promise.allSettled(buyers.map((x) => book(s, x, soon(10))));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  for (const x of r) if (x.status === "rejected") refused("slot_taken")(x.reason);
  assert.equal(await active(s), 1);
  assert.equal(await db.marketOrder.count({ where: { buyerId: { in: buyers.map((x) => x.id) } } }), 1);
});

test("the seller's lock is enough on its own, with the constraint taken away", { skip }, async () => {
  const s = await service();
  const visit = await db.marketListing.findUniqueOrThrow({ where: { id: s.listingId } });
  const long = { ...s, listingId: (await db.marketListing.create({ data: { sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Long visit", slug: "lv-" + rnd(), description: "x", categoryId: visit.categoryId, priceCents: 10_000, serviceDetail: { create: { durationMinutes: 90, depositBps: 2500, leadTimeHours: 0 } } } })).id };
  const buyers = await Promise.all(Array.from({ length: 20 }, user));
  await db.$executeRawUnsafe('ALTER TABLE "Booking" DROP CONSTRAINT "Booking_one_at_a_time"');
  try {
    // Two services from one shop, at 10:00 for an hour and 10:30 for an hour and a half. It's still one booking at a time.
    const r = await Promise.allSettled(buyers.map((x, i) => (i % 2 ? book(s, x, soon(10)) : book(long, x, soon(10.5)))));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(await active(s), 1);
  } finally {
    await db.booking.updateMany({ where: { sellerId: s.seller.id }, data: { status: "EXPIRED" } });
    await db.$executeRawUnsafe(constraint("Booking_one_at_a_time"));
  }
});

// ---- holding and releasing -----------------------------------------------------

test("a hold keeps what was agreed: seller, price, zone and cutoff come from the server", { skip }, async () => {
  const s = await service({ timezone: "America/Los_Angeles" }), buyer = await user();
  const { slots } = await b.loadSlots(s.listingId, {});
  const held = await book(s, buyer, slots[10].startAt);
  assert.deepEqual([held.status, held.sellerId, held.buyerId, held.timezone, held.priceCents, held.depositCents, held.balanceCents, held.cancelFreeHours, held.rescheduleCount],
    ["PENDING_PAYMENT", s.seller.id, buyer.id, "America/Los_Angeles", 10_000, 2500, 7500, 48, 0]);
  assert.equal(held.endAt - held.startAt, HOUR);
  const [entry] = await db.auditLog.findMany({ where: { resourceId: held.id } });
  assert.equal(entry.action, "market.booking.held");
  assert.doesNotMatch(JSON.stringify(entry.metadata), /Hidden|Carlisle|17013/);

  const own = await service({ detail: { cancelFreeHours: 0 } });
  assert.equal((await book(own, buyer, soon(10))).cancelFreeHours, 0);
});

test("an overdue hold frees its time for the next buyer, and a live one doesn't", { skip }, async () => {
  const s = await service(), [one, two] = [await user(), await user()];
  const held = await book(s, one, soon(10));
  await assert.rejects(book(s, two, soon(10)), refused("slot_taken"));
  const later = new Date(held.holdExpiresAt.getTime());
  assert.ok((await b.loadSlots(s.listingId, {}, later)).slots.some((x) => x.startAt.getTime() === soon(10).getTime()), "shown as open again");
  const next = await book(s, two, soon(10), { now: later });
  assert.equal(next.status, "PENDING_PAYMENT");
  assert.equal((await db.booking.findUniqueOrThrow({ where: { id: held.id } })).status, "EXPIRED");
  assert.equal(await db.auditLog.count({ where: { resourceId: held.id, action: "market.booking.released" } }), 1);
});

test("an overdue hold whose payment is still open, or was paid, is never given away", { skip }, async () => {
  for (const payment of ["OPEN", "PAID"]) {
    const s = await service(), [one, two] = [await user(), await user()];
    const held = await book(s, one, soon(10), { payment });
    const later = new Date(held.holdExpiresAt.getTime() + HOUR);
    assert.ok(!(await b.loadSlots(s.listingId, {}, later)).slots.some((x) => x.startAt.getTime() === soon(10).getTime()));
    await assert.rejects(book(s, two, soon(10), { now: later }), refused("slot_taken"));
    const release = () => db.$transaction((tx) => b.releaseHold(tx, { bookingId: held.id, outcome: "EXPIRED", by: "system" }));
    assert.equal(await release(), false);
    // Closing the payment is what frees it.
    await db.marketPayment.updateMany({ where: { order: { buyerId: one.id } }, data: { status: "EXPIRED" } });
    assert.equal(await release(), true);
    assert.equal(await release(), false, "only once");
    await book(s, two, soon(10), { now: later });
  }
});

test("a confirmed booking can't be released, however old its hold is", { skip }, async () => {
  const s = await service(), [one, two] = [await user(), await user()];
  const held = await book(s, one, soon(10));
  await db.booking.update({ where: { id: held.id }, data: { status: "CONFIRMED" } });
  assert.equal(await db.$transaction((tx) => b.releaseHold(tx, { bookingId: held.id, outcome: "CANCELED_BY_BUYER", by: "system" })), false);
  await assert.rejects(book(s, two, soon(10), { now: new Date(held.holdExpiresAt.getTime() + HOUR) }), refused("slot_taken"));
});

test("only times that are really open can be held, whatever the browser sends", { skip }, async () => {
  const s = await service({ detail: { leadTimeHours: 24 } }), buyer = await user();
  for (const at of [soon(10.5), soon(8), soon(17), new Date(Date.now() - DAY), new Date(soon(10).getTime() + 1)]) await assert.rejects(book(s, buyer, at), refused("slot_not_open"));
  await assert.rejects(book(s, buyer, soon(10), { now: new Date(soon(10).getTime() - 24 * HOUR + 1000) }), refused("slot_not_open"));
  await db.availabilityException.create({ data: { sellerId: s.seller.id, date: soon(0), closed: true } });
  await assert.rejects(book(s, buyer, soon(10)), refused("slot_not_open"));
  await assert.rejects(book(s, buyer, soon(34), { depositCents: 0 }), refused("booking_deposit"));
  await assert.rejects(book(s, buyer, soon(34), { depositCents: 10_001 }), refused("booking_deposit"));
  await db.seller.update({ where: { id: s.seller.id }, data: { status: "SUSPENDED" } });
  await assert.rejects(book(s, buyer, soon(34)), refused("not_bookable"));
});

// ---- the public slots API ----------------------------------------------------------

test("the slots API: times, the zone's name, and nothing about other buyers", { skip }, async () => {
  const s = await service({ timezone: "America/Los_Angeles", rules: [[1200, 1320]] }), buyer = await user();
  // Saturday January 9, 2027 in Los Angeles is closed. 8 PM there is already Sunday in UTC.
  await db.availabilityException.create({ data: { sellerId: s.seller.id, date: new Date("2027-01-09"), closed: true } });
  await book(s, buyer, new Date("2027-01-09T04:00:00Z"));
  const r = await api(SLOTS, { id: s.listingId, query: { from: "2027-01-08", to: "2027-01-10" } });
  assert.deepEqual([r.code, r.body], [200, {
    timezone: "America/Los_Angeles", more: false,
    slots: ["2027-01-09T05:00:00.000Z", "2027-01-11T04:00:00.000Z", "2027-01-11T05:00:00.000Z"].map((x) => ({ startAt: x, endAt: new Date(Date.parse(x) + HOUR).toISOString() })),
  }]);
  assert.equal((await api(SLOTS, { id: s.listingId })).code, 200);
  for (const query of [{ from: "2027-02-30" }, { to: "2027-01-10" }, { from: "2027-01-10", to: "2027-01-09" }, { from: "2027-01-01", to: "2027-03-02" }, { from: ["2027-01-01", "2027-01-02"] }, { from: "tomorrow" }]) {
    assert.equal((await api(SLOTS, { id: s.listingId, query })).code, 400, JSON.stringify(query));
  }
  assert.equal((await api(SLOTS, { id: s.listingId, query: { from: "2027-01-01", to: "2027-03-01" } })).code, 200, "60 days");
  assert.equal((await api(SLOTS, { id: s.listingId, method: "POST" })).code, 405);
});

test("the slots API is a 404 for anything that can't be booked", { skip }, async () => {
  const s = await service();
  const code = async (id = s.listingId) => (await api(SLOTS, { id })).code;
  assert.equal(await code(), 200);
  assert.equal(await code("nope"), 404);
  const goods = await db.marketListingVariant.findUniqueOrThrow({ where: { id: await s.listing() } });
  assert.equal(await code(goods.listingId), 404, "goods");

  const check = async (what, change, undo) => {
    await change();
    try { assert.equal(await code(), 404, what); } finally { await undo(); }
    assert.equal(await code(), 200, what + ", put back");
  };
  const listing = (data) => () => db.marketListing.update({ where: { id: s.listingId }, data });
  const seller = (data) => () => db.seller.update({ where: { id: s.seller.id }, data });
  for (const status of ["DRAFT", "PENDING_REVIEW", "REJECTED", "UNPUBLISHED"]) await check(status, listing({ status }), listing({ status: "APPROVED" }));
  for (const status of ["SUSPENDED", "CLOSED", "DRAFT"]) await check("seller " + status, seller({ status }), seller({ status: "ACTIVE" }));
  await check("market off", () => flags({ on: false }), () => flags({}));
  await check("booking off", () => flags({ booking: false }), () => flags({}));
  await check("closed category", () => db.marketCategory.update({ where: { id: s.categoryId }, data: { active: false } }), () => db.marketCategory.update({ where: { id: s.categoryId }, data: { active: true } }));
  const deposit = (depositBps) => () => db.serviceListingDetail.update({ where: { listingId: s.listingId }, data: { depositBps } });
  await check("no deposit", deposit(0), deposit(2500));

  // Production: locked, then unlocked, then a test seller.
  await check("production without the unlock", () => env("production"), () => env());
  try {
    env("production", "1");
    assert.equal(await code(), 200);
    await seller({ isTest: true })();
    assert.equal(await code(), 404, "test seller on production");
    env("preview");
    assert.equal(await code(), 200, "test seller on Preview");
  } finally { env(); }
});

test("the slots API is rate limited by visitor", { skip }, async () => {
  const s = await service();
  const ip = "10.9.9." + rnd();
  for (let i = 0; i < 60; i++) assert.equal((await api(SLOTS, { id: s.listingId, ip })).code, 200);
  const r = await api(SLOTS, { id: s.listingId, ip });
  assert.deepEqual([r.code, r.headers["Retry-After"]], [429, "60"]);
  assert.equal((await api(SLOTS, { id: s.listingId })).code, 200, "someone else");
});

// ---- the seller's own page ------------------------------------------------------------

test("an owner or manager changes hours; each change is checked and audited", { skip }, async () => {
  const s = await service({ rules: [] });
  const manager = await user();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: manager.id, role: "MANAGER" } });
  const nine = { weekday: 1, startMinute: 540, endMinute: 720 };
  const made = await api(RULES, { as: s.owner, method: "POST", body: nine });
  assert.equal(made.code, 201);
  const id = made.body.rule.id;
  const clash = await api(RULES, { as: manager, method: "POST", body: { weekday: 1, startMinute: 700, endMinute: 800 } });
  assert.deepEqual([clash.code, clash.body.code], [409, "hours_overlap"]);
  assert.match(clash.body.error, /9:00 AM to 12:00 PM on Monday/);
  const second = await api(RULES, { as: manager, method: "POST", body: { weekday: 1, startMinute: 720, endMinute: 800 } });
  assert.equal(second.code, 201, "back to back");
  assert.equal((await api(RULE, { as: manager, id, method: "PATCH", body: { ...nine, endMinute: 730 } })).code, 409);
  assert.equal((await api(RULE, { as: manager, id, method: "PATCH", body: { ...nine, startMinute: 480 } })).code, 200, "it doesn't clash with itself");
  for (const body of [{ ...nine, endMinute: 540 }, { ...nine, weekday: 9 }, { ...nine, sellerId: "x" }, {}]) assert.equal((await api(RULES, { as: s.owner, method: "POST", body })).code, 400);

  // Turned off, it can overlap. Turning it on again can't.
  const off = await api(RULES, { as: s.owner, method: "POST", body: { ...nine, active: false } });
  assert.equal(off.code, 201);
  assert.equal((await api(RULE, { as: s.owner, id: off.body.rule.id, method: "PATCH", body: { ...nine, active: true } })).code, 409);
  assert.equal((await api(RULE, { as: s.owner, id: off.body.rule.id, method: "DELETE" })).code, 200);
  assert.equal((await api(RULE, { as: s.owner, id: off.body.rule.id, method: "DELETE" })).code, 404);

  const tomorrow = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
  const day = await api(DATES, { as: manager, method: "POST", body: { date: tomorrow, closed: true } });
  assert.deepEqual([day.code, day.body.exception.date], [201, tomorrow]);
  assert.equal((await api(DATES, { as: manager, method: "POST", body: { date: tomorrow, closed: false, startMinute: 60, endMinute: 120 } })).code, 409);
  assert.equal((await api(DATES, { as: manager, method: "POST", body: { date: "2020-01-01", closed: true } })).code, 400);
  const list = await api("seller/availability/index", { as: s.owner });
  assert.deepEqual([list.body.timezone, list.body.rules.map((r) => [r.weekday, r.startMinute, r.endMinute]), list.body.exceptions.length], ["UTC", [[1, 480, 720], [1, 720, 800]], 1]);
  assert.equal((await api(DATE, { as: manager, id: day.body.exception.id, method: "DELETE" })).code, 200);

  const log = await db.auditLog.findMany({ where: { action: { startsWith: "market.availability." }, metadata: { path: ["sellerId"], equals: s.seller.id } }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(log.map((x) => x.action.slice(20)), ["rule_added", "rule_added", "rule_changed", "rule_added", "rule_deleted", "date_added", "date_removed"]);
  assert.deepEqual([log[2].actorId, log[2].metadata.from.startMinute, log[2].metadata.to.startMinute], [manager.id, 540, 480]);
});

test("a change that can't be audited isn't saved", { skip }, async () => {
  const s = await service({ rules: [] });
  const broken = new Proxy(db, { get: (t, k) => (k !== "$transaction" ? t[k] : (fn) => t.$transaction((tx) => fn(new Proxy(tx, { get: (x, n) => (n === "auditLog" ? { create: async () => { throw new Error("audit failed"); } } : x[n]) })))) });
  const lib = loadServer("src/lib/market/availability.ts", { ...base, "@/lib/db": { db: broken } });
  await assert.rejects(lib.createRule({ ctx: { userId: s.owner.id, email: s.owner.email, role: "OWNER", seller: s.seller }, ip: null }, { weekday: 1, startMinute: 0, endMinute: 60, active: true }), /audit failed/);
  assert.equal(await db.availabilityRule.count({ where: { sellerId: s.seller.id } }), 0);
});

test("20 overlapping hours added at once: one is saved", { skip }, async () => {
  const s = await service({ rules: [] });
  const r = await Promise.all(Array.from({ length: 20 }, (_, i) => api(RULES, { as: s.owner, method: "POST", body: { weekday: 1, startMinute: 540 + i, endMinute: 720 + i } })));
  assert.equal(r.filter((x) => x.code === 201).length, 1);
  assert.equal(await db.availabilityRule.count({ where: { sellerId: s.seller.id } }), 1);
});

test("staff can look but not change, and another seller's hours are a 404", { skip }, async () => {
  const s = await service(), other = await service(), staff = await user(), stranger = await user();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: staff.id, role: "STAFF" } });
  const rule = await db.availabilityRule.findFirstOrThrow({ where: { sellerId: s.seller.id } });
  const date = await db.availabilityException.create({ data: { sellerId: s.seller.id, date: soon(0), closed: true } });
  const body = { weekday: rule.weekday, startMinute: 0, endMinute: 60 };
  const writes = (as) => Promise.all([
    api(RULES, { as, method: "POST", body }), api(RULE, { as, id: rule.id, method: "PATCH", body }), api(RULE, { as, id: rule.id, method: "DELETE" }),
    api(DATES, { as, method: "POST", body: { date: "2027-06-01", closed: true } }), api(DATE, { as, id: date.id, method: "DELETE" }),
  ]).then((r) => r.map((x) => x.code));
  assert.deepEqual(await writes(staff), [403, 403, 403, 403, 403]);
  assert.equal((await api("seller/availability/index", { as: staff })).body.rules.length, 7);
  assert.deepEqual(await writes(null), [401, 401, 401, 401, 401]);
  assert.deepEqual(await writes(stranger), [404, 404, 404, 404, 404]);
  for (const [route, id, method] of [[RULE, rule.id, "PATCH"], [RULE, rule.id, "DELETE"], [DATE, date.id, "DELETE"]]) assert.equal((await api(route, { as: other.owner, id, method, body })).code, 404);
  assert.equal((await api("seller/availability/index", { as: other.owner, query: { sellerId: s.seller.id } })).code, 404);
  assert.deepEqual(await db.availabilityRule.findUnique({ where: { id: rule.id } }), rule);

  await db.seller.update({ where: { id: s.seller.id }, data: { status: "SUSPENDED" } });
  assert.deepEqual(await writes(s.owner), [403, 403, 403, 403, 403]);
  await flags({ on: false });
  try { assert.deepEqual(await writes(other.owner), [404, 404, 404, 404, 404]); } finally { await flags({}); }
});

test("the availability page names the zone, and shows staff no buttons", { skip }, async () => {
  const s = await service({ timezone: "America/Los_Angeles", detail: { durationMinutes: 600 } }), staff = await user();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: staff.id, role: "STAFF" } });
  await db.availabilityException.create({ data: { sellerId: s.seller.id, date: new Date("2028-01-08"), closed: true } });
  const page = async (as) => {
    const mod = loadServer("src/pages/account/seller/availability.tsx", base);
    site.session = as;
    const r = await quiet(() => mod.getServerSideProps({ req: {}, res: { setHeader() {} }, query: {}, resolvedUrl: "/account/seller/availability" }));
    if (r.notFound) return "404";
    if (r.redirect) return r.redirect.destination;
    JSON.stringify(r.props);
    return renderToStaticMarkup(React.createElement(mod.default, r.props));
  };
  const own = await page(s.owner);
  assert.match(own, /Pacific Time \(America\/Los_Angeles\)/);
  assert.match(own, /Open 7 days a week/);
  assert.match(own, /9:00 AM to 5:00 PM/);
  assert.match(own, /Saturday, January 8, 2028/);
  assert.match(own, /takes 10 hours, which is longer than any of your weekly hours/);
  assert.match(own, />Add hours</);
  const seen = await page(staff);
  assert.match(seen, /9:00 AM to 5:00 PM/);
  assert.doesNotMatch(seen, /<button|<form/);
  assert.equal(await page(await user()), "404");
  assert.match(await page(null), /^\/signin\?callbackUrl=/);
  await db.seller.update({ where: { id: s.seller.id }, data: { status: "SUSPENDED" } });
  assert.match(await page(s.owner), /^\/account\/seller\?sellerId=/);
  await flags({ on: false });
  try { assert.equal(await page(s.owner), "404"); } finally { await flags({}); }
});
