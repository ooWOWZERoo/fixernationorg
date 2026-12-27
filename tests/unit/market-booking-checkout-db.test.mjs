// Booking a service and paying its deposit (SP-M4b) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connect, db, disconnect, gateway, mails, order, quiet, rnd, shop, skip, stubs, terms, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const FLAGS = ["market.enabled", "market.checkoutEnabled", "market.bookingEnabled"];
const SQL = fs.readFileSync(new URL("../../prisma/migrations/20270104_market_m4a_booking/migration.sql", import.meta.url), "utf8");
const ADDRESS = { line1: "12 Hidden Lane", line2: "", city: "Carlisle", state: "PA", zip: "17013", county: "" };
const site = { session: null, gw: null };
let base, b, checkout, finalize, release, close, sim, commission, refunds, webhook, saved, savedEnv;

before(async () => {
  await connect();
  if (skip) return;
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
    "@/lib/market/gateway": { getGateway: async () => site.gw },
  };
  b = loadServer("src/lib/market/bookings.ts", base);
  checkout = loadServer("src/lib/market/booking-checkout.ts", base);
  finalize = loadServer("src/lib/market/finalize.ts", base).finalizeMarketPayment;
  release = loadServer("src/lib/market/reservations.ts", base);
  close = loadServer("src/lib/market/close-payment.ts", base).closeOpenPayment;
  commission = loadServer("src/lib/market/commission.ts", base);
  refunds = loadServer("src/lib/market/refund.ts", base);
  webhook = loadServer("src/lib/market/webhook.ts", base).handleMarketEvent;
  sim = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  savedEnv = [process.env.VERCEL_ENV, process.env.FNO_MARKET_PROD_UNLOCK];
  saved = await db.setting.findMany({ where: { key: { in: FLAGS } } });
  await flags({});
  await db.setting.upsert({ where: { key: "market.rules.cancelFreeHours" }, create: { key: "market.rules.cancelFreeHours", value: "48" }, update: { value: "48" } });
  if ((await db.$queryRaw`SELECT 1 FROM pg_constraint WHERE conname = 'Booking_one_at_a_time'`).length === 0) {
    await db.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS btree_gist");
    await db.$executeRawUnsafe(SQL.match(/ALTER TABLE "Booking" ADD CONSTRAINT "Booking_one_at_a_time"[^;]+;/)[0]);
  }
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
async function flags({ enabled = true, checkoutEnabled = true, bookingEnabled = true }) {
  for (const [name, v] of Object.entries({ enabled, checkoutEnabled, bookingEnabled })) await db.setting.upsert({ where: { key: "market." + name }, create: { key: "market." + name, value: v ? "1" : "0" }, update: { value: v ? "1" : "0" } });
}

/** A shop open 9 to 5 every day, UTC, with one hour-long service offered across Pennsylvania. */
async function service({ detail = {}, listing = {}, category = {}, area = {} } = {}) {
  const s = await shop();
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone: "UTC" } });
  const c = await db.marketCategory.create({ data: { slug: "sv-" + rnd(), name: "Services", taxCode: "txcd_99999999", ...category } });
  const territory = await db.territory.create({ data: { name: "Area " + rnd(), scope: "STATE", state: "PA", ...area } });
  const l = await db.marketListing.create({
    data: {
      sellerId: s.seller.id, type: "SERVICE", status: "APPROVED", title: "Visit " + rnd(), slug: "v-" + rnd(), description: "x", categoryId: c.id, priceCents: 10_000,
      variants: { create: { label: "Default" } }, serviceDetail: { create: { durationMinutes: 60, depositBps: 2500, leadTimeHours: 0, ...detail } }, territories: { create: { territoryId: territory.id } }, ...listing,
    },
    include: { serviceDetail: true },
  });
  await db.availabilityRule.createMany({ data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ sellerId: s.seller.id, weekday, startMinute: 540, endMinute: 1020 })) });
  const depositCents = Math.floor((l.priceCents * l.serviceDetail.depositBps + 5000) / 10_000);
  return { ...s, listing: l, listingId: l.id, categoryId: c.id, depositCents };
}
/** Midnight UTC a week from now, plus some hours. */
const soon = (hours) => new Date(Math.floor(Date.now() / DAY) * DAY + 7 * DAY + hours * HOUR);
const by = (who) => ({ actor: { id: who.id, email: who.email }, ip: "1.2.3.4" });

const start = (s, who, g, { now, ...over } = {}) => quiet(() => checkout.startBookingCheckout(
  { listingId: s.listingId, startAt: soon(10), address: ADDRESS, promoCode: null, expectedPriceCents: s.listing.priceCents, expectedDepositCents: s.depositCents, terms, buyer: { id: who.id, email: who.email }, by: by(who), userAgent: "test", ...over },
  { gateway: g.gw, automaticTax: false, now },
));
/** A saved booking checkout, not paid yet. */
async function open(opts = {}, over) {
  const s = opts.s ?? (await service(opts)), who = opts.who ?? (await user()), g = opts.g ?? gateway();
  const r = await start(s, who, g, over);
  const o = await order(r.orderId);
  return { s, who, g, ...r, sessionId: o.payments[0].stripeCheckoutSessionId, paymentId: o.payments[0].id, transferGroup: o.transferGroup, subId: o.subOrders[0].id, lineId: o.subOrders[0].lines[0].id };
}
const pay = (c, opts) => sim.paySimulatedSession(c.g.store, { sessionId: c.sessionId, transferGroup: c.transferGroup, ...opts });
async function booked(opts, over) {
  const c = await open(opts, over);
  await pay(c);
  assert.equal((await quiet(() => finalize(c.g.gw, c.sessionId))).state, "paid");
  return c;
}
const booking = (c) => db.booking.findUniqueOrThrow({ where: { id: c.bookingId } });
const refused = (code) => (err) => { assert.equal(err.code, code, String(err)); return true; };
const count = (s) => Promise.all([db.booking.count({ where: { sellerId: s.seller.id } }), db.marketSubOrder.count({ where: { sellerId: s.seller.id } })]);
const actions = async (id) => (await db.auditLog.findMany({ where: { resourceId: id }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
/** Moves the hold and the payment into the past, as if the buyer had walked away. */
const overdue = async (c) => {
  const past = new Date(Date.now() - 60_000);
  await db.marketPayment.update({ where: { id: c.paymentId }, data: { expiresAt: past } });
  await db.booking.update({ where: { id: c.bookingId }, data: { holdExpiresAt: past } });
};
const sweep = (c, gw = c.g.gw) => quiet(() => release.releaseExpiredReservations({ loadGateway: async () => gw, bookingSellerId: c.s.seller.id }));

/** Every journal on the order adds up to zero. Returns the account totals. */
async function ledger(orderId) {
  const byJournal = {}, byAccount = {};
  for (const r of await db.marketLedgerEntry.findMany({ where: { orderId } })) {
    byJournal[r.journalId] = (byJournal[r.journalId] ?? 0) + r.amountCents;
    byAccount[r.account] = (byAccount[r.account] ?? 0) + r.amountCents;
  }
  assert.ok(Object.keys(byJournal).length > 0 && Object.values(byJournal).every((n) => n === 0), JSON.stringify(byJournal));
  return byAccount;
}

// ---- starting ----------------------------------------------------------------

test("booking: the time is held, and Stripe is asked for the deposit only", { skip }, async () => {
  const c = await open();
  const o = await order(c.orderId), bk = await booking(c), [sent] = c.g.sent;
  assert.deepEqual([o.status, o.subtotalCents, o.totalCents, o.payments.length], ["PENDING", 10_000, 2500, 1]);
  assert.deepEqual([o.payments[0].kind, o.payments[0].status, o.payments[0].amountCents, o.payments[0].attempt], ["DEPOSIT", "OPEN", 2500, 1]);
  assert.deepEqual([bk.status, bk.depositCents, bk.balanceCents, bk.cancelFreeHours, bk.startAt.getTime()], ["PENDING_PAYMENT", 2500, 7500, 48, soon(10).getTime()]);
  assert.deepEqual([bk.serviceAddress.line1, bk.serviceAddress.state], ["12 Hidden Lane", "PA"]);
  const line = o.subOrders[0].lines[0];
  assert.deepEqual([line.type, line.grossCents, line.platformFeeCents], ["SERVICE", 10_000, 1500]);
  assert.deepEqual([line.termsSnapshot.booking.depositBps, line.termsSnapshot.booking.depositCents, line.termsSnapshot.booking.cancelFreeHours], [2500, 2500, 48]);
  assert.deepEqual(sent.lines.map((l) => [l.unitAmountCents, l.quantity]), [[2500, 1]]);
  assert.equal(sent.discount, null);
  // The hold, the payment and Stripe's page all end at the same second.
  assert.deepEqual([bk.holdExpiresAt.getTime(), o.payments[0].expiresAt.getTime(), o.expiresAt.getTime()], Array(3).fill(sent.expiresAt * 1000));
  assert.match(sent.successUrl, new RegExp("/account/bookings/" + c.bookingId + "\\?checkout=success$"));
  assert.doesNotMatch(JSON.stringify(sent), /Hidden Lane|17013/, "Stripe isn't given the address");
  assert.equal(o.acceptances.length, 1);
});

test("a listing's own free cancellation hours are the ones saved, zero included", { skip }, async () => {
  const c = await open({ detail: { cancelFreeHours: 0 } });
  assert.equal((await booking(c)).cancelFreeHours, 0);
  assert.equal((await order(c.orderId)).subOrders[0].lines[0].termsSnapshot.booking.cancelFreeHours, 0);
});

test("what can't be booked is refused, and nothing is saved or held", { skip }, async () => {
  const who = await user();
  const no = async (code, opts, over = {}, buyer = who) => {
    const s = await service(opts), g = gateway();
    await assert.rejects(start(s, buyer === "owner" ? s.owner : buyer, g, over), refused(code), code);
    assert.deepEqual([...(await count(s)), g.sent.length], [0, 0, 0], code);
  };
  await no("no_deposit", { detail: { depositBps: 0 } });
  await no("deposit_too_small", { listing: { priceCents: 199 }, detail: { depositBps: 2000 } });
  await no("promo_not_for_bookings", {}, { promoCode: "SAVE10" });
  await no("own_listing", {}, {}, "owner");
  await no("address_outside_area", {}, { address: { ...ADDRESS, city: "Columbus", state: "OH", zip: "43004" } });
  await no("address_invalid", {}, { address: { ...ADDRESS, line1: " " } });
  await no("address_county_needed", { area: { scope: "COUNTY", county: "Cumberland" } });
  await no("price_changed", {}, { expectedDepositCents: 2499 });
  await no("price_changed", {}, { expectedPriceCents: 9999 });
  await no("slot_not_open", {}, { startAt: soon(3) });
  await no("slot_not_open", {}, { startAt: new Date("2999-12-31T10:00:00Z") });
  await no("not_bookable", { listing: { status: "DRAFT" } });
  await assert.rejects(start({ ...(await service()), listingId: "nope" }, who, gateway()), refused("not_bookable"));
});

test("a category that needs a license: refused without one, and it only counts in its own state", { skip }, async () => {
  const s = await service({ category: { requiresCredential: { kinds: ["LICENSE"] } } }), who = await user();
  await assert.rejects(start(s, who, gateway()), refused("credential_missing"));
  const row = (over) => db.marketSellerCredential.create({ data: { sellerId: s.seller.id, kind: "LICENSE", status: "VERIFIED", issuer: "Board", jurisdiction: "PA", expiresAt: new Date(Date.now() + 90 * DAY), verifiedAt: new Date(), verifiedBy: "test", checkedSource: "site", checkedNote: "ok", submittedBy: "test", ...over } });
  await row({ jurisdiction: "OH" });
  await row({ expiresAt: new Date(Date.now() - 3 * DAY) });
  await assert.rejects(start(s, who, gateway()), refused("credential_missing"), "another state, and one that ran out");
  assert.deepEqual(await count(s), [0, 0]);
  await row({});
  // Also offered in Ohio's neighbor: an address there needs that state's license.
  const wv = await db.territory.create({ data: { name: "WV " + rnd(), scope: "STATE", state: "WV" } });
  await db.marketListingTerritory.create({ data: { listingId: s.listingId, territoryId: wv.id } });
  await assert.rejects(start(s, who, gateway(), { address: { ...ADDRESS, city: "Wheeling", state: "WV", zip: "26003" } }), refused("credential_missing"));
  assert.ok((await start(s, who, gateway())).bookingId);
});

test("the seller has to be ready, and test sellers can't be booked on production", { skip }, async () => {
  const s = await service(), who = await user();
  const seller = (data) => db.seller.update({ where: { id: s.seller.id }, data });
  for (const [bad, good] of [[{ agreementAcceptedVersion: null }, { agreementAcceptedVersion: 1 }], [{ stripeTransfersActive: false }, { stripeTransfersActive: true }], [{ stripeSimulated: false }, { stripeSimulated: true }]]) {
    await seller(bad);
    await assert.rejects(start(s, who, gateway()), refused("seller_not_ready"), JSON.stringify(bad));
    await seller(good);
  }
  await seller({ isTest: true });
  try {
    env("production", "1");
    await assert.rejects(start(s, who, gateway()), refused("not_bookable"));
  } finally { env(); }
  assert.deepEqual(await count(s), [0, 0]);
});

test("20 buyers at once for one time: exactly one gets it, and nobody else has an order", { skip }, async () => {
  const s = await service(), g = gateway();
  const people = await Promise.all(Array.from({ length: 20 }, user));
  const r = await Promise.allSettled(people.map((p) => start(s, p, g)));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
  for (const x of r) if (x.status === "rejected") refused("slot_taken")(x.reason);
  assert.deepEqual(await count(s), [1, 1]);
});

test("one buyer pressing twice, or starting over: one live checkout at the end", { skip }, async () => {
  const s = await service(), who = await user(), g = gateway();
  await Promise.allSettled([start(s, who, g), start(s, who, g)]);
  const live = () => db.booking.findMany({ where: { sellerId: s.seller.id, status: "PENDING_PAYMENT" } });
  assert.equal((await live()).length, 1);
  const again = await start(s, who, g, { startAt: soon(12) });
  assert.deepEqual((await live()).map((x) => x.id), [again.bookingId]);
  const old = await db.booking.findFirstOrThrow({ where: { sellerId: s.seller.id, startAt: soon(10) } });
  assert.equal(old.status, "CANCELED_BY_BUYER");
});

// ---- ending without payment ------------------------------------------------------

test("Stripe is closed before the time is given back, and if it can't be, the time stays held", { skip }, async () => {
  const c = await open();
  await overdue(c);
  const seen = [];
  const watching = { ...c.g.gw, expireCheckoutSession: async (i) => { seen.push((await booking(c)).status); return c.g.gw.expireCheckoutSession(i); } };
  const down = { ...c.g.gw, expireCheckoutSession: async () => { throw new Error("no answer"); } };
  assert.equal((await sweep(c, down)).released, 0);
  assert.equal((await booking(c)).status, "PENDING_PAYMENT");
  await assert.rejects(start(c.s, await user(), { gw: down }), refused("slot_taken"), "still theirs");
  assert.equal((await sweep(c, watching)).released, 1);
  assert.deepEqual(seen, ["PENDING_PAYMENT"], "still held while Stripe was closing");
  assert.equal((await booking(c)).status, "EXPIRED");
  assert.equal((await c.g.gw.retrieveCheckoutSession(c.sessionId)).status, "expired");
  assert.deepEqual(await actions(c.bookingId), ["market.booking.held", "market.booking.released"]);
  assert.ok((await start(c.s, await user(), c.g)).bookingId, "open to others again");
});

test("an overdue hold doesn't wait for the daily run: the next buyer's checkout clears it", { skip }, async () => {
  const c = await open();
  await overdue(c);
  const next = await start(c.s, await user(), c.g);
  assert.equal((await booking(c)).status, "EXPIRED");
  assert.equal((await db.booking.findUniqueOrThrow({ where: { id: next.bookingId } })).status, "PENDING_PAYMENT");
});

test("the daily job and Run now free overdue times, and a Stripe problem never stops payouts", { skip }, async () => {
  const c = await open();
  await overdue(c);
  assert.equal(await quiet(() => release.releaseOverdueHolds(async () => { throw new Error("down"); })).then((r) => r.released), 0);
  await quiet(() => release.releaseOverdueHolds(async () => c.g.gw));
  assert.equal((await booking(c)).status, "EXPIRED");

  const d = await open();
  await overdue(d);
  site.gw = d.g.gw;
  const admin = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "SUPER_ADMIN" } });
  const r = await api("admin/market/payouts/run", { as: admin, body: {} });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.equal((await booking(d)).status, "EXPIRED");
});

test("Stripe failing to open the page gives the time back", { skip }, async () => {
  const s = await service(), g = gateway();
  await assert.rejects(start(s, await user(), { gw: { ...g.gw, createCheckoutSession: async () => { throw new Error("down"); } } }), refused("stripe_failed"));
  assert.equal(await db.booking.count({ where: { sellerId: s.seller.id, status: "PENDING_PAYMENT" } }), 0);
});

// ---- the hold race -----------------------------------------------------------------

/** A held booking whose payment is closed, so another one can be opened for it. */
async function heldWithoutPayment() {
  const c = await open();
  await db.marketPayment.update({ where: { id: c.paymentId }, data: { status: "EXPIRED" } });
  return { ...c, hold: (await booking(c)).holdExpiresAt };
}
const latch = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };
const LONG = { timeout: 30_000, maxWait: 30_000 };
/** Never both: a time given away and a payment page still open for it. */
async function neverBoth(c) {
  const open = await db.marketPayment.count({ where: { orderId: c.orderId, status: "OPEN" } });
  const { status } = await booking(c);
  assert.ok(!(open > 0 && status !== "PENDING_PAYMENT"), status + " with an open payment");
  return [status, open];
}
const waits = async (p) => assert.equal(await Promise.race([p.then(() => "finished", () => "finished"), new Promise((r) => setTimeout(() => r("waiting"), 400))]), "waiting");

test("a payment being opened, not saved yet: freeing overdue holds waits for it and leaves the booking alone", { skip }, async () => {
  const c = await heldWithoutPayment();
  const [inserted, commit] = [latch(), latch()];
  const opening = db.$transaction(async (tx) => {
    await b.openDepositPayment(tx, { bookingId: c.bookingId, simulated: true, now: new Date(c.hold.getTime() - 1000) });
    inserted.go();
    await commit.p;
  }, LONG);
  await inserted.p;
  const freeing = db.$transaction((tx) => b.expireOverdueHolds(tx, c.s.seller.id, new Date(c.hold.getTime() + 1000)), LONG);
  await waits(freeing).catch(async (e) => { commit.go(); await opening; await freeing; await neverBoth(c); throw e; });
  commit.go();
  await opening;
  assert.equal(await freeing, 0);
  assert.deepEqual(await neverBoth(c), ["PENDING_PAYMENT", 1]);
});

test("a hold being freed, not saved yet: opening a payment waits, looks again and refuses", { skip }, async () => {
  const c = await heldWithoutPayment();
  const [freed, commit] = [latch(), latch()];
  const freeing = db.$transaction(async (tx) => {
    assert.equal(await b.expireOverdueHolds(tx, c.s.seller.id, new Date(c.hold.getTime() + 1000)), 1);
    freed.go();
    await commit.p;
  }, LONG);
  await freed.p;
  const opening = db.$transaction((tx) => b.openDepositPayment(tx, { bookingId: c.bookingId, simulated: true, now: new Date(c.hold.getTime() - 1000) }), LONG);
  const result = assert.rejects(opening, refused("hold_ended"));
  await new Promise((r) => setTimeout(r, 300));
  commit.go();
  await freeing;
  await result;
  assert.deepEqual(await neverBoth(c), ["EXPIRED", 0]);
});

test("a payment being closed while another is opened for the same booking: the second one is refused", { skip }, async () => {
  const c = await open();
  const [closed, commit] = [latch(), latch()];
  const closing = db.$transaction(async (tx) => {
    assert.equal(await close(tx, { paymentId: c.paymentId, outcome: "EXPIRED", reason: "session_expired", by: "system", now: new Date() }), true);
    closed.go();
    await commit.p;
  }, LONG);
  await closed.p;
  const result = assert.rejects(db.$transaction((tx) => b.openDepositPayment(tx, { bookingId: c.bookingId, simulated: true, now: new Date() }), LONG), refused("hold_ended"));
  await new Promise((r) => setTimeout(r, 300));
  commit.go();
  await closing;
  await result;
  assert.deepEqual(await neverBoth(c), ["EXPIRED", 0]);
});

test("a payment isn't opened for a hold that ran out, even before anyone frees it", { skip }, async () => {
  const c = await heldWithoutPayment();
  const opening = (now) => db.$transaction((tx) => b.openDepositPayment(tx, { bookingId: c.bookingId, simulated: true, now }));
  await assert.rejects(opening(c.hold), refused("hold_ended"));
  const p = await opening(new Date(c.hold.getTime() - 1));
  assert.deepEqual([p.kind, p.attempt, p.amountCents, p.expiresAt.getTime()], ["DEPOSIT", 2, 2500, c.hold.getTime()]);
});

// ---- paying --------------------------------------------------------------------

test("a paid deposit confirms the booking, and only the deposit's share is earned", { skip }, async () => {
  const c = await open();
  await pay(c);
  mails.length = 0;
  const all = await Promise.all(Array.from({ length: 5 }, () => quiet(() => finalize(c.g.gw, c.sessionId))));
  assert.equal(all.filter((r) => r.state === "paid").length, 1);
  assert.ok(all.every((r) => ["paid", "already_paid"].includes(r.state)));
  const o = await order(c.orderId), [sub] = o.subOrders;
  assert.deepEqual([o.status, (await booking(c)).status, sub.payoutEligibleAt, sub.platformFeeCents], ["PAID", "CONFIRMED", null, 1500]);
  const fee = o.payments[0].processingFeeCents;
  const l = await ledger(c.orderId);
  assert.equal(l.PLATFORM_REVENUE, -375);
  assert.equal(l.SELLER_PAYABLE, -(2500 - 375 - fee));
  assert.deepEqual(await actions(c.bookingId), ["market.booking.held", "market.booking.confirmed"]);
  // Buyer and seller each hear once. Neither email has the address.
  assert.equal(mails.filter((m) => m.to === c.who.email).length, 1);
  assert.equal(mails.filter((m) => m.to === c.s.owner.email).length, 1);
  const audits = await db.auditLog.findMany({ where: { resourceId: { in: [c.bookingId, c.orderId] } } });
  assert.doesNotMatch(JSON.stringify([mails, audits]), /Hidden Lane|17013|escrow/i);
  assert.doesNotMatch(JSON.stringify(mails.map((m) => m.text)), /—/);
});

test("a 100% deposit leaves no balance and earns the whole fee", { skip }, async () => {
  const c = await booked({ detail: { depositBps: 10_000 }, listing: { priceCents: 9999 } });
  const bk = await booking(c);
  assert.deepEqual([bk.depositCents, bk.balanceCents, bk.status], [9999, 0, "CONFIRMED"]);
  assert.equal((await ledger(c.orderId)).PLATFORM_REVENUE, -(await order(c.orderId)).subOrders[0].platformFeeCents);
  assert.doesNotMatch(c.g.sent[0].lines[0].name, /Deposit/);
});

test("odd cents: deposit and balance make up the price, and the fee on both makes one full fee", { skip }, async () => {
  const { earnedCents } = loadServer("src/lib/market/booking-core.ts", base);
  for (const [priceCents, depositBps, deposit] of [[9999, 2500, 2500], [10_001, 5000, 5001], [333, 3333, 111]]) {
    const c = await booked({ detail: { depositBps }, listing: { priceCents } });
    const bk = await booking(c), fee = (await order(c.orderId)).subOrders[0].platformFeeCents;
    assert.deepEqual([bk.depositCents, bk.depositCents + bk.balanceCents], [deposit, priceCents]);
    const onDeposit = -(await ledger(c.orderId)).PLATFORM_REVENUE;
    assert.equal(onDeposit, earnedCents(fee, deposit, priceCents));
    assert.equal(onDeposit + (earnedCents(fee, priceCents, priceCents) - onDeposit), fee);
  }
});

test("paid just as the hold ends: the sweep records the payment and keeps the booking", { skip }, async () => {
  const c = await open();
  await pay(c);
  await overdue(c);
  const r = await sweep(c);
  assert.deepEqual([r.paid, r.released, (await booking(c)).status, (await order(c.orderId)).status], [1, 0, "CONFIRMED", "PAID"]);
  const d = await open();
  await pay(d);
  await overdue(d);
  const ended = { id: "evt_" + rnd(), type: "checkout.session.expired", data: { object: { id: d.sessionId, metadata: { marketOrderId: d.orderId } } } };
  await Promise.allSettled([sweep(d), quiet(() => finalize(d.g.gw, d.sessionId)), quiet(() => webhook(ended, async () => d.g.gw))]);
  assert.deepEqual([(await booking(d)).status, (await order(d.orderId)).status], ["CONFIRMED", "PAID"]);
  await ledger(d.orderId);
});

test("paid after the time was given back: nobody loses their booking, and the money waits for a person", { skip }, async () => {
  const c = await open();
  await overdue(c);
  await sweep(c);
  const other = await booked({ s: c.s });
  await pay(c, { evenIfEnded: true });
  assert.equal((await quiet(() => finalize(c.g.gw, c.sessionId))).state, "late");
  const o = await order(c.orderId);
  assert.deepEqual([o.status, (await booking(c)).status, (await booking(other)).status], ["EXPIRED", "EXPIRED", "CONFIRMED"]);
  assert.match(o.reviewReason, /deposit after this checkout had ended/);
  assert.equal(await db.marketPayoutHold.count({ where: { subOrderId: c.subId, releasedAt: null } }), 1);
  assert.ok((await actions(c.bookingId)).includes("market.booking.paid_late"));
  await ledger(c.orderId);
});

test("a Super Admin can refund the deposit, and no more than the deposit", { skip }, async () => {
  const c = await booked();
  const admin = await db.user.update({ where: { id: (await user()).id }, data: { adminRole: "SUPER_ADMIN" } });
  const ask = (lines) => ({ orderId: c.orderId, request: { lines, shipping: [] }, waive: false });
  await assert.rejects(refunds.previewRefund(ask([{ lineId: c.lineId, cents: 2501 }])));
  const preview = await refunds.previewRefund(ask([{ lineId: c.lineId, cents: 2500 }]));
  assert.equal(preview.amountCents, 2500);
  await quiet(() => refunds.startRefund({ ...ask([{ lineId: c.lineId, cents: 2500 }]), reason: "Seller asked", waiverReason: null, nonce: "n-" + rnd(), expectedCents: 2500, by: by(admin) }, async () => c.g.gw));
  assert.equal((await ledger(c.orderId)).PLATFORM_REVENUE ?? 0, 0);
});

// ---- commission (no code works on a booking today, so this calls it directly) ---------------

async function affiliate(ratePercent, userId) {
  const a = await db.affiliateAssignment.create({ data: { userId: userId ?? (await user()).id, affiliateType: "AFFILIATE", status: "ACTIVE", assignedBy: "test" } });
  await db.commissionRule.create({ data: { affiliateId: a.id, name: "Market", type: "PERCENTAGE", rate: String(ratePercent / 100), appliesTo: "MARKET", active: true, pendingDays: 0 } });
  return a.id;
}
const lineInput = (c, affiliateId, price, fee) => ({ orderId: c.orderId, subOrderId: c.subId, lineId: c.lineId, sellerId: c.s.seller.id, affiliateId, promoCode: "X", buyerUserId: c.who.id, listCents: price, feeCents: fee, commissionCapBps: null, simulated: true });
const inTx = (fn) => db.$transaction(fn, LONG);
const rows = (c) => db.commissionLedger.findMany({ where: { sourceType: "MARKET_ORDER_LINE", sourceRef: { startsWith: c.lineId } }, orderBy: { createdAt: "asc" } });
const cents = (d) => Math.round(Number(d) * 100);

test("commission on the deposit and then the balance is what one full payment would have earned", { skip }, async () => {
  for (const [priceCents, depositBps] of [[9999, 2500], [10_001, 3333], [10_000, 5000]]) {
    const c = await booked({ detail: { depositBps }, listing: { priceCents } }), full = await booked({ detail: { depositBps: 10_000 }, listing: { priceCents } });
    const id = await affiliate(5), fee = (await order(c.orderId)).subOrders[0].platformFeeCents;
    const input = lineInput(c, id, priceCents, fee);
    const whole = await inTx((tx) => commission.accrueLineCommission(tx, lineInput(full, id, priceCents, fee)));
    const first = await inTx((tx) => commission.accrueLineCommission(tx, { ...input, collectedCents: (c.s.depositCents) }));
    assert.ok(first.commissionCents > 0 && first.commissionCents < whole.commissionCents);
    // A new rate since then changes nothing.
    await db.commissionRule.updateMany({ where: { affiliateId: id }, data: { rate: "0.09" } });
    const both = await Promise.all([1, 2, 3].map(() => inTx((tx) => commission.accrueCommissionTopUp(tx, input))));
    assert.equal(both.filter((r) => r.status === "accrued").length, 1);
    assert.equal(first.commissionCents + both.find((r) => r.status === "accrued").commissionCents, whole.commissionCents);
    const [row, ...more] = await rows(c);
    assert.deepEqual([more.length, cents(row.commissionAmount), cents(row.grossAmount)], [0, whole.commissionCents, priceCents]);
    assert.equal(-(await ledger(c.orderId)).COMMISSION_PAYABLE, whole.commissionCents);
  }
});

test("a deposit's commission already paid out: the balance gets a row of its own", { skip }, async () => {
  const c = await booked(), id = await affiliate(5), input = lineInput(c, id, 10_000, 1500);
  await inTx((tx) => commission.accrueLineCommission(tx, { ...input, collectedCents: 2500 }));
  const [first] = await rows(c);
  await db.commissionLedger.update({ where: { id: first.id }, data: { status: "PAID" } });
  const r = await inTx((tx) => commission.accrueCommissionTopUp(tx, input));
  const both = await rows(c);
  assert.deepEqual(both.map((x) => [x.sourceRef, x.status, cents(x.commissionAmount)]), [[c.lineId, "PAID", 125], [c.lineId + ":topUp", "APPROVED", 375]]);
  assert.equal(r.commissionCents, 375);
  await ledger(c.orderId);
});

test("nobody earns commission on their own shop's booking, on the deposit or the balance", { skip }, async () => {
  const c = await booked(), own = await affiliate(5, c.s.owner.id);
  const input = lineInput(c, own, 10_000, 1500);
  assert.equal((await inTx((tx) => commission.accrueLineCommission(tx, { ...input, collectedCents: 2500 }))).status, "blocked");
  assert.equal((await inTx((tx) => commission.accrueCommissionTopUp(tx, input))).status, "nothing_due");
  // Joined the shop between the two payments.
  const d = await booked(), a = await db.affiliateAssignment.findUniqueOrThrow({ where: { id: await affiliate(5) } });
  const later = lineInput(d, a.id, 10_000, 1500);
  assert.equal((await inTx((tx) => commission.accrueLineCommission(tx, { ...later, collectedCents: 2500 }))).status, "accrued");
  await db.sellerMember.create({ data: { sellerId: d.s.seller.id, userId: a.userId, role: "MANAGER" } });
  assert.equal((await inTx((tx) => commission.accrueCommissionTopUp(tx, later))).status, "blocked");
  assert.equal(cents((await rows(d))[0].commissionAmount), 125);
});

// ---- the API and the pages --------------------------------------------------------

async function api(route, { as = null, method = "POST", body = {}, query = {} } = {}) {
  site.session = as;
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(x) { this.body = JSON.parse(JSON.stringify(x)); return this; } };
  await quiet(() => handler({ method, query, body, headers: { "x-forwarded-for": "10.1.1." + rnd() }, socket: {} }, res));
  return res;
}
const body = (s, over = {}) => ({ listingId: s.listingId, startAt: soon(10).toISOString(), address: ADDRESS, expectedPriceCents: 10_000, expectedDepositCents: 2500, termsDocumentId: terms.documentId, termsBodyHash: terms.bodyHash, agreed: true, ...over });
const BOOK = "market/checkout/booking";

test("the API: every switch has to be on, the buyer signed in, and the terms agreed to", { skip }, async () => {
  const s = await service(), who = await user();
  site.gw = gateway().gw;
  for (const off of ["enabled", "checkoutEnabled", "bookingEnabled"]) {
    await flags({ [off]: false });
    assert.equal((await api(BOOK, { as: who, body: body(s) })).code, 404, off);
  }
  await flags({});
  try {
    env("production");
    assert.equal((await api(BOOK, { as: who, body: body(s) })).code, 404, "production, locked");
  } finally { env(); }
  assert.equal((await api(BOOK, { body: body(s) })).code, 401);
  assert.equal((await api(BOOK, { as: who, method: "GET" })).code, 405);
  for (const bad of [{ agreed: false }, { startAt: "tomorrow" }, { depositCents: 1 }, { address: null }]) assert.equal((await api(BOOK, { as: who, body: body(s, bad) })).code, 400, JSON.stringify(bad));
  assert.equal((await api(BOOK, { as: who, body: body(s, { promoCode: "SAVE" }) })).code, 400);
  assert.deepEqual(await count(s), [0, 0]);
  const ok = await api(BOOK, { as: who, body: body(s) });
  assert.equal(ok.code, 201, JSON.stringify(ok.body));
  assert.deepEqual(Object.keys(ok.body).sort(), ["bookingId", "orderId", "url"]);
  assert.equal((await api(BOOK, { as: await user(), body: body(s) })).code, 409);
});

test("the times API refuses dates more than a year out, with or without an end", { skip }, async () => {
  const s = await service();
  const get = (query) => api("market/listings/[id]/slots", { method: "GET", query: { id: s.listingId, ...query } });
  const day = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  for (const query of [{ from: "2999-12-31" }, { from: "2999-12-31", to: "2999-12-31" }, { from: "2999-12-01" }, { from: day(370) }]) assert.equal((await get(query)).code, 400, JSON.stringify(query));
  for (const query of [{ from: day(364) }, { from: day(30), to: day(60) }]) assert.equal((await get(query)).code, 200, JSON.stringify(query));
});

async function page(file, { as, params = {}, query = {}, url = "/x" }) {
  site.session = as;
  const mod = loadServer("src/pages/account/" + file, base);
  const r = await quiet(() => mod.getServerSideProps({ req: { headers: {}, cookies: {} }, res: { setHeader() {} }, params, query: { ...params, ...query }, resolvedUrl: url }));
  return { ...r, html: r.props ? renderToStaticMarkup(React.createElement(mod.default, JSON.parse(JSON.stringify(r.props)))) : null };
}

test("the buyer sees their booking, the seller theirs, and nobody else either", { skip }, async () => {
  const c = await open(), stranger = await user();
  site.gw = c.g.gw;
  await pay(c);
  // Coming back from Stripe records the payment, even with no webhook.
  const one = await page("bookings/[id].tsx", { as: c.who, params: { id: c.bookingId }, query: { checkout: "success" } });
  assert.match(one.html, /You&#x27;re booked/);
  for (const part of ["12 Hidden Lane", "$25.00", "$75.00", "$100.00"]) assert.ok(one.html.includes(part), part);
  assert.doesNotMatch(one.html, /escrow|—|\$3\.75|platform fee/i);
  assert.equal((await booking(c)).status, "CONFIRMED");
  assert.equal((await page("bookings/[id].tsx", { as: stranger, params: { id: c.bookingId } })).notFound, true);
  assert.match((await page("bookings/index.tsx", { as: c.who })).html, new RegExp(c.s.listing.title));
  assert.doesNotMatch((await page("bookings/index.tsx", { as: c.who })).html, /Hidden Lane/);
  assert.equal((await page("bookings/index.tsx", { as: stranger })).props.list, null);

  const theirs = await page("seller/bookings.tsx", { as: c.s.owner });
  assert.match(theirs.html, /12 Hidden Lane/);
  assert.doesNotMatch(theirs.html, new RegExp(c.who.email.replace(/\./g, "\\.")));
  const other = await service();
  assert.equal((await page("seller/bookings.tsx", { as: other.owner })).props.data.total, 0);
  assert.ok(!(await page("seller/bookings.tsx", { as: other.owner, query: { seller: c.s.seller.id, sellerId: c.s.seller.id } })).html?.includes("Hidden Lane"));

  // The order's own address leads to the booking, and records stay readable with the marketplace off.
  assert.equal((await page("market-orders/[id].tsx", { as: c.who, params: { id: c.orderId } })).redirect.destination, "/account/bookings/" + c.bookingId);
  await flags({ enabled: false });
  try {
    assert.ok((await page("bookings/[id].tsx", { as: c.who, params: { id: c.bookingId } })).html);
    assert.ok((await page("seller/bookings.tsx", { as: c.s.owner })).html);
    assert.equal((await page("bookings/index.tsx", { as: stranger })).notFound, true);
  } finally { await flags({}); }
});

test("an unpaid booking isn't the seller's business yet", { skip }, async () => {
  const c = await open();
  const r = await page("seller/bookings.tsx", { as: c.s.owner, query: { view: "all" } });
  assert.equal(r.props.data.total, 0);
  assert.doesNotMatch(r.html, /Hidden Lane/);
});

test("the listing page offers the Book button only while it can be booked, and the admin order shows the booking", { skip }, async () => {
  const c = await booked();
  site.gw = c.g.gw;
  site.session = null;
  const listing = loadServer("src/lib/market/booking-offer.ts", base).loadBookingOffer;
  const { offer } = await listing(c.s.listing.slug, null);
  assert.deepEqual([offer.priceCents, offer.depositCents, offer.signedIn, offer.terms], [10_000, 2500, false, null]);
  assert.ok((await listing(c.s.listing.slug, c.who.id)).offer.terms.bodyHash);
  assert.equal((await listing(c.s.listing.slug, c.s.owner.id)).offer, null);
  await db.serviceListingDetail.update({ where: { listingId: c.s.listingId }, data: { depositBps: 0 } });
  assert.equal((await listing(c.s.listing.slug, null)).offer, null);

  const o = await loadServer("src/lib/market/order-views.ts", base).loadAdminOrder(c.orderId);
  assert.deepEqual([o.subOrders[0].booking.status, o.subOrders[0].booking.balanceCents, o.subOrders[0].itemsCents, o.subOrders[0].platformFeeCents], ["CONFIRMED", 7500, 2500, 375]);
  assert.doesNotMatch(JSON.stringify(o), /Hidden Lane/);
});

test("the free cancellation time is the same before paying, in the confirmation and on the booking page", { skip }, async () => {
  const { cancelText } = loadServer("src/lib/market/booking-text.ts", {});
  const s = await service();
  // Midnight UTC is the evening before in New York, so a page that used the wrong clock would name another day.
  await db.seller.update({ where: { id: s.seller.id }, data: { timezone: "America/New_York" } });
  const rule = (value) => db.setting.update({ where: { key: "market.rules.cancelFreeHours" }, data: { value } });
  const startAt = soon(16);
  await rule("30");
  try {
    const { loadBookingOffer } = loadServer("src/lib/market/booking-offer.ts", base);
    const { offer } = await loadBookingOffer(s.listing.slug, null);
    assert.deepEqual([offer.cancelFreeHours, offer.timezone], [30, "America/New_York"]);
    const expected = cancelText({ startAt, timezone: "America/New_York", cancelFreeHours: 30 }, new Date());
    const { loadListing } = loadServer("src/lib/market/storefront.ts", base);
    assert.equal((await loadListing(s.listing.slug, true, { req: {}, res: {}, gaveUp: false })).listing.service.freeCancel, "Free to cancel up to 30 hours before the start");
    assert.match(expected, /That's 30 hours before the start/);
    const html = (x) => x.replace(/'/g, "&#x27;");

    const { BookingSummary } = loadServer("src/components/market/BookService.tsx", base);
    const summary = (at) => renderToStaticMarkup(React.createElement(BookingSummary, { offer, startAt: at }));
    assert.ok(summary(startAt.toISOString()).includes(html(expected)));
    assert.doesNotMatch(summary(""), /Canceling/);
    assert.match(fs.readFileSync(new URL("../../src/components/market/BookService.tsx", import.meta.url), "utf8"), /<BookingSummary offer=\{o\} startAt=\{startAt\} \/>[\s\S]*type="submit"/);

    const who = await user();
    // The seller's cutoff moved after the page was opened: nothing is held or charged until the buyer has seen it.
    await assert.rejects(start(s, who, gateway(), { startAt, expectedCancelFreeHours: 48 }), refused("cancel_terms_changed"));
    assert.deepEqual(await count(s), [0, 0]);
    site.session = who;
    site.gw = gateway().gw;
    const res = { setHeader() {}, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } };
    await quiet(() => loadServer("src/pages/api/market/checkout/booking.ts", base).default({
      method: "POST", headers: {}, socket: {}, query: {},
      body: { listingId: s.listingId, startAt: startAt.toISOString(), address: ADDRESS, expectedPriceCents: 10_000, expectedDepositCents: 2500, expectedCancelFreeHours: 48, termsDocumentId: terms.documentId, termsBodyHash: terms.bodyHash, agreed: true },
    }, res));
    assert.deepEqual([res.code, res.body.code], [409, "cancel_terms_changed"], JSON.stringify(res.body));
    assert.deepEqual(await count(s), [0, 0]);
    const c = await open({ s, who }, { startAt, expectedCancelFreeHours: offer.cancelFreeHours });
    site.gw = c.g.gw;
    assert.ok((await page("bookings/[id].tsx", { as: who, params: { id: c.bookingId } })).html.includes(html(expected)), "while the deposit is waiting");
    await pay(c);
    // The rule changes before the buyer hears back. What they agreed to still counts.
    await rule("72");
    assert.equal((await quiet(() => finalize(c.g.gw, c.sessionId))).state, "paid");
    await quiet(() => loadServer("src/lib/market/order-notify.ts", base).sendPendingMarketNotifications());
    const mail = mails.find((m) => m.to === who.email);
    assert.ok(mail.text.includes(expected), mail.text);
    assert.ok((await db.notification.findFirstOrThrow({ where: { userId: who.id, type: "MARKET_BOOKING_CONFIRMED" } })).body.endsWith(expected));
    assert.ok((await page("bookings/[id].tsx", { as: who, params: { id: c.bookingId } })).html.includes(html(expected)));

    await db.setting.delete({ where: { key: "market.rules.cancelFreeHours" } });
    assert.equal((await loadBookingOffer(s.listing.slug, null)).offer, null, "no rule, no booking");
  } finally {
    await db.setting.upsert({ where: { key: "market.rules.cancelFreeHours" }, create: { key: "market.rules.cancelFreeHours", value: "48" }, update: { value: "48" } });
  }
});

test("a seller adding a service is told what a blank cancellation box means", { skip }, async () => {
  const s = await service();
  const r = await page("seller/listings/[id].tsx", { as: s.owner, params: { id: s.listingId } });
  assert.equal(r.props.cancelDefault, 48);
  assert.match(r.html, /Leave it blank to use our default\.[^<]*Free to cancel up to 48 hours before the start/);
  assert.doesNotMatch(r.html, /Leave blank for none/);
  assert.equal((await page("seller/listings/new.tsx", { as: s.owner })).props.cancelDefault, 48);
});
