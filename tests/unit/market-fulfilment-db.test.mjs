// Seller fulfilment (SP-M3c) against a real, throwaway Postgres. See _market-db.mjs for how to run it.
// Needs the M3c migration's two CHECK constraints. `db push` leaves them out, so this file adds them from the migration.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connect, db, disconnect, gateway, mails, order, quiet, rnd, shop, skip, start, stubs, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

const DAY = 86_400_000;
let base, finalize, sim, fulfil, auto, buyer, stranger, admin;
const site = { session: null, on: true };

before(async () => {
  await connect();
  if (skip) return;
  finalize = loadServer("src/lib/market/finalize.ts", stubs).finalizeMarketPayment;
  sim = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
    "@/components/layout/AdminLayout": { AdminLayout: ({ children }) => children },
    "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: true }), getClientIp: () => "1.2.3.4" },
    "@/lib/market/flags": { getMarketFlags: async () => ({ stripeMode: "simulated" }), isMarketEnabled: async () => site.on, marketEnv: () => ({}) },
    // Delivering and shipping never ask Stripe for anything. If any of it tried, this would stop it.
    "@/lib/market/gateway": { getGateway: async () => { throw new Error("the gateway must not be used"); } },
    "@/lib/market/checklist-data": { loadChecklist: async () => ({ steps: [], agreement: null, simulatedMode: true }) },
  };
  fulfil = loadServer("src/lib/market/fulfilment.ts", base);
  auto = loadServer("src/lib/market/auto-delivery.ts", base);
  [buyer, stranger] = [await user(), await user()];
  admin = { ...(await user()), adminRole: "ADMIN" };
  // The rules the migration inserts. A database built with db push doesn't have them.
  for (const [name, value] of Object.entries({ autoDeliveryDays: "14", payoutDelayDays: "7", newSellerDelayDays: "14", newSellerPeriodDays: "90" })) {
    await db.setting.upsert({ where: { key: "market.rules." + name }, create: { key: "market.rules." + name, value }, update: { value } });
  }
  const have = await db.$queryRaw`SELECT conname FROM pg_constraint WHERE conname IN ('MarketSubOrder_shipped_needs_tracking', 'MarketSubOrder_shipped_has_date')`;
  if (have.length < 2) {
    const sql = fs.readFileSync(new URL("../../prisma/migrations/20270101_market_m3c_fulfilment/migration.sql", import.meta.url), "utf8");
    for (const stmt of sql.match(/ALTER TABLE [^;]+;/g)) await db.$executeRawUnsafe(stmt).catch(() => {});
  }
});
after(disconnect);
const as = (u, over = {}) => Object.assign(site, { session: u, on: true }, over);

/** A paid order from a new shop, with the buyer's address saved. */
async function sold({ who = buyer, s, tier, activatedDaysAgo, handlingDays } = {}) {
  const sh = s ?? (await shop());
  if (tier || activatedDaysAgo !== undefined) {
    await db.seller.update({ where: { id: sh.seller.id }, data: { ...(tier ? { tier } : {}), ...(activatedDaysAgo !== undefined ? { activatedAt: new Date(Date.now() - activatedDaysAgo * DAY) } : {}) } });
  }
  const g = gateway();
  const { orderId } = await start(who, [[await sh.listing(), 1]], g.gw);
  const o = await order(orderId);
  const sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(g.store, { sessionId, transferGroup: o.transferGroup });
  await quiet(() => finalize(g.gw, sessionId));
  await db.marketOrder.update({ where: { id: orderId }, data: { shippingAddress: { name: "Sam Buyer", address: { line1: "12 Hidden Lane", city: "Harrisburg", state: "PA", postalCode: "17013", country: "US" } } } });
  const subId = (await order(orderId)).subOrders[0].id;
  if (handlingDays !== undefined) await db.marketSubOrder.update({ where: { id: subId }, data: { handlingDays } });
  return { s: sh, orderId, subId, buyer: who };
}

async function api(route, { id, method = "POST", body, query = {} } = {}) {
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, query: { ...(id ? { id } : {}), ...query }, body, headers: {}, socket: {} }, res));
  return res;
}
const SELLER = "market/seller/orders/[id]/";
const UPS = { carrier: "UPS", trackingNumber: "1Z999AA10123456784" };
const row = (id) => db.marketSubOrder.findUniqueOrThrow({ where: { id } });
const audits = (subId, action) => db.auditLog.findMany({ where: { resourceId: subId, ...(action ? { action } : {}) }, orderBy: { createdAt: "asc" } });
const ship = (c, over = {}) => api(SELLER + "ship", { id: c.subId, body: { ...UPS, ...over } });

async function pageProps(file, { id, query = {} } = {}) {
  const mod = loadServer("src/pages/account/" + file + ".tsx", base);
  const r = await quiet(() => mod.getServerSideProps({ req: {}, res: { setHeader() {} }, params: { id }, query, resolvedUrl: "/x" }));
  if (r.notFound) return "404";
  if (r.redirect) return r.redirect.destination;
  JSON.stringify(r.props);
  return renderToStaticMarkup(React.createElement(mod.default, r.props));
}

test("shipping without a carrier and tracking number is refused by the API and by the database", { skip }, async () => {
  const c = await sold();
  as(c.s.owner);
  for (const body of [{}, { carrier: "UPS" }, { trackingNumber: "1Z999AA10123456784" }, { ...UPS, trackingNumber: "" }, { ...UPS, trackingNumber: "   " }, { ...UPS, trackingNumber: "12" }, { ...UPS, trackingNumber: "12345<b>" }, { carrier: "Other", trackingNumber: "12345678" }, { carrier: "Teleport", trackingNumber: "12345678" }, { ...UPS, extra: 1 }]) {
    assert.equal((await api(SELLER + "ship", { id: c.subId, body })).code, 400, JSON.stringify(body));
  }
  const still = await row(c.subId);
  assert.deepEqual([still.status, still.shippedAt, still.carrier, still.trackingNumber], ["PAID", null, null, null]);
  assert.equal((await audits(c.subId)).length, 0);

  // Even code that skips the checks above can't save a shipped order without both.
  const raw = (sql) => db.$executeRawUnsafe(sql.replace("$ID", c.subId));
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "shippedAt" = now() WHERE id = '$ID'`), /shipped_needs_tracking/);
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "shippedAt" = now(), "carrier" = 'UPS' WHERE id = '$ID'`), /shipped_needs_tracking/);
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "shippedAt" = now(), "trackingNumber" = '12345' WHERE id = '$ID'`), /shipped_needs_tracking/);
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "shippedAt" = now(), "carrier" = '  ', "trackingNumber" = '12345' WHERE id = '$ID'`), /shipped_needs_tracking/);
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "shippedAt" = now(), "carrier" = 'UPS', "trackingNumber" = ' ' WHERE id = '$ID'`), /shipped_needs_tracking/);
  await assert.rejects(raw(`UPDATE "MarketSubOrder" SET "status" = 'SHIPPED' WHERE id = '$ID'`), /shipped_has_date/);
  await assert.rejects(db.marketSubOrder.update({ where: { id: c.subId }, data: { status: "SHIPPED", shippedAt: new Date() } }), /shipped_needs_tracking/);
  assert.equal((await row(c.subId)).status, "PAID");
  assert.equal(await raw(`UPDATE "MarketSubOrder" SET "status" = 'SHIPPED', "shippedAt" = now(), "carrier" = 'UPS', "trackingNumber" = '12345' WHERE id = '$ID'`), 1);
});

test("a seller accepts, ships and fixes tracking; each step is audited and the buyer is told", { skip }, async () => {
  const c = await sold();
  mails.length = 0;
  as(c.s.owner);
  assert.deepEqual((await api(SELLER + "accept", { id: c.subId, body: {} })).body, { status: "ACCEPTED" });
  assert.equal((await api(SELLER + "accept", { id: c.subId, body: {} })).code, 409, "accepting twice");
  assert.equal((await api(SELLER + "tracking", { id: c.subId, body: UPS })).code, 409, "no tracking to fix before it ships");
  let r = await ship(c, { trackingNumber: "1z 999 aa1 0123456784" });
  assert.deepEqual([r.code, r.body], [200, { status: "SHIPPED" }]);
  let sub = await row(c.subId);
  assert.deepEqual([sub.status, sub.carrier, sub.trackingNumber], ["SHIPPED", "UPS", "1Z999AA10123456784"]);
  assert.ok(sub.acceptedAt && sub.shippedAt);
  assert.equal((await api(SELLER + "ship", { id: c.subId, body: UPS })).code, 409, "shipping twice");
  assert.equal((await api(SELLER + "accept", { id: c.subId, body: {} })).code, 409, "no going back to accepted");

  // The buyer gets the email, with tracking and no address, and a notice on the site.
  const mail = mails.find((m) => /has shipped/.test(m.subject));
  assert.ok(mail && mail.to === buyer.email, "shipping email");
  assert.match(mail.text, /Tracking number: 1Z999AA10123456784/);
  assert.doesNotMatch(mail.text + mail.html, /Hidden Lane|Harrisburg|17013/);
  assert.equal(await db.notification.count({ where: { userId: buyer.id, type: "MARKET_ORDER_SHIPPED", link: "/account/market-orders/" + c.orderId } }), 1);
  assert.equal(await db.marketNotification.count({ where: { kind: "BUYER_ORDER_SHIPPED", ref: c.subId, sentAt: { not: null } } }), 1);

  // Fixing tracking keeps the old and new details; saving the same details again does nothing.
  assert.deepEqual((await api(SELLER + "tracking", { id: c.subId, body: { carrier: "Other", otherCarrier: "Pine Tree Couriers", trackingNumber: "PT-998877" } })).body, { changed: true });
  assert.deepEqual((await api(SELLER + "tracking", { id: c.subId, body: { carrier: "Other", otherCarrier: "Pine Tree Couriers", trackingNumber: "PT-998877" } })).body, { changed: false });
  assert.equal((await api(SELLER + "tracking", { id: c.subId, body: { carrier: "UPS", trackingNumber: "" } })).code, 400);
  const changes = await audits(c.subId, "market.suborder.tracking_changed");
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].metadata.old, { carrier: "UPS", trackingNumber: "1Z999AA10123456784" });
  assert.deepEqual(changes[0].metadata.new, { carrier: "Pine Tree Couriers", trackingNumber: "PT-998877" });
  assert.equal(changes[0].actorId, c.s.owner.id);
  assert.equal(mails.filter((m) => /has shipped/.test(m.subject)).length, 1, "a correction sends no second shipping email");
  assert.deepEqual((await audits(c.subId)).map((a) => a.action), ["market.suborder.accepted", "market.suborder.shipped", "market.suborder.tracking_changed"]);

  // Once it is delivered the details are locked.
  await fulfil.markDeliveredByAdmin({ orderId: c.orderId, subOrderId: c.subId, reason: "Test delivery", by: { actor: { id: admin.id, email: admin.email }, ip: null } });
  assert.equal((await api(SELLER + "tracking", { id: c.subId, body: UPS })).code, 409);
  sub = await row(c.subId);
  assert.equal(sub.trackingNumber, "PT-998877");
});

test("shipping straight from paid also accepts the order", { skip }, async () => {
  const c = await sold();
  as(c.s.owner);
  assert.equal((await ship(c)).code, 200);
  const sub = await row(c.subId);
  assert.equal(sub.status, "SHIPPED");
  assert.deepEqual(sub.acceptedAt?.getTime(), sub.shippedAt?.getTime());
  const [shipped] = await audits(c.subId, "market.suborder.shipped");
  assert.deepEqual([shipped.metadata.from, shipped.metadata.acceptedWithShipping], ["PAID", true]);
});

test("two clicks at once ship the order once", { skip }, async () => {
  const c = await sold();
  mails.length = 0;
  as(c.s.owner);
  const results = await Promise.all([ship(c), ship(c), ship(c, { trackingNumber: "ZZZ99999" })]);
  assert.deepEqual(results.map((r) => r.code).sort(), [200, 409, 409]);
  assert.equal((await audits(c.subId, "market.suborder.shipped")).length, 1);
  assert.equal(await db.marketNotification.count({ where: { kind: "BUYER_ORDER_SHIPPED", ref: c.subId } }), 1);
  assert.equal(mails.filter((m) => /has shipped/.test(m.subject)).length, 1);
  assert.equal(await db.notification.count({ where: { userId: buyer.id, type: "MARKET_ORDER_SHIPPED", link: "/account/market-orders/" + c.orderId } }), 1);
  // And the same for delivery: the buyer's click and an admin's together.
  const by = { actor: { id: admin.id, email: admin.email }, ip: null };
  const both = await Promise.allSettled([
    fulfil.markReceivedByBuyer({ orderId: c.orderId, subOrderId: c.subId, buyerId: buyer.id, by: { actor: { id: buyer.id, email: buyer.email }, ip: null } }),
    fulfil.markDeliveredByAdmin({ orderId: c.orderId, subOrderId: c.subId, reason: "Phoned the buyer", by }),
  ]);
  assert.deepEqual(both.map((b) => b.status), ["fulfilled", "fulfilled"]);
  assert.deepEqual(both.map((b) => b.value).sort(), ["already", "delivered"]);
  assert.equal((await audits(c.subId, "market.suborder.delivered")).length, 1);
});

test("a STAFF member can ship, but still can't edit listings", { skip }, async () => {
  const c = await sold();
  const helper = await user();
  await db.sellerMember.create({ data: { sellerId: c.s.seller.id, userId: helper.id, role: "STAFF" } });
  as(helper);
  assert.equal((await api("market/seller/listings/index", { body: {} })).code, 403);
  assert.equal((await api(SELLER + "accept", { id: c.subId, body: {} })).code, 200);
  assert.equal((await ship(c)).code, 200);
  assert.equal((await api(SELLER + "tracking", { id: c.subId, body: { carrier: "FedEx", trackingNumber: "ABC12345" } })).code, 200);
  assert.equal((await audits(c.subId, "market.suborder.shipped"))[0].actorId, helper.id);
  // The shared guard behind the listing routes: the default for a change is MANAGER, and the new option lowers it for these routes.
  const { sellerRequest } = loadServer("src/lib/market/seller-api.ts", base);
  const ask = async (opts) => { const res = { code: 200, setHeader() {}, status(x) { this.code = x; return this; }, json() { return this; } }; return (await sellerRequest({ method: "POST", query: {}, headers: {}, socket: {} }, res, opts)) ? "ok" : res.code; };
  assert.deepEqual([await ask(), await ask({ existingRecords: true }), await ask({ minRole: "STAFF" }), await ask({ minRole: "MANAGER" })], [403, 403, "ok", 403]);
  await db.seller.update({ where: { id: c.s.seller.id }, data: { status: "SUSPENDED" } });
  assert.deepEqual([await ask({ minRole: "STAFF" }), await ask({ minRole: "STAFF", statuses: ["ACTIVE", "SUSPENDED"] })], [403, "ok"]);
});

test("with the marketplace off, a seller still ships, and a suspended one can too", { skip }, async () => {
  const c = await sold();
  as(c.s.owner, { on: false });
  assert.equal((await api(SELLER + "accept", { id: c.subId, body: {} })).code, 200);
  await db.seller.update({ where: { id: c.s.seller.id }, data: { status: "SUSPENDED" } });
  assert.equal((await ship(c)).code, 200);
  // The page says so, and shows the address, with the market off.
  const html = await pageProps("seller/orders/[id]", { id: c.subId });
  assert.match(html, /Your seller account is suspended/);
  assert.match(html, /12 Hidden Lane/);
  assert.match(html, /1Z999AA10123456784/);
  assert.match(await pageProps("seller/orders/index", { query: { view: "all" } }), /Shipped/);
  // A closed account can look, and can't change anything.
  const d = await sold();
  await db.seller.update({ where: { id: d.s.seller.id }, data: { status: "CLOSED" } });
  as(d.s.owner, { on: false });
  assert.equal((await ship(d)).code, 403);
  assert.equal((await api(SELLER + "accept", { id: d.subId, body: {} })).code, 403);
  assert.match(await pageProps("seller/orders/[id]", { id: d.subId }), /isn&#x27;t active/);
  assert.equal((await row(d.subId)).status, "PAID");
  // A seller who never sold anything gets a 404 for the list while it's off, and an empty list while it's on.
  const idle = await shop();
  as(idle.owner, { on: false });
  assert.equal(await pageProps("seller/orders/index"), "404");
  assert.equal(await pageProps("seller/index"), "404");
  as(idle.owner);
  assert.match(await pageProps("seller/orders/index"), /Nothing to ship/);
  assert.match(await pageProps("seller/index"), /No sales yet/);
});

test("another seller's order is a 404 everywhere, and so is one that was never paid", { skip }, async () => {
  const c = await sold();
  const other = await shop();
  as(other.owner);
  for (const r of ["accept", "ship", "tracking"]) assert.equal((await api(SELLER + r, { id: c.subId, body: UPS })).code, 404, r);
  assert.equal(await pageProps("seller/orders/[id]", { id: c.subId }), "404");
  assert.doesNotMatch(await pageProps("seller/orders/index", { query: { view: "all" } }), new RegExp(c.subId));
  assert.equal((await row(c.subId)).status, "PAID");
  // The buyer isn't a seller either.
  as(buyer);
  for (const r of ["accept", "ship"]) assert.equal((await api(SELLER + r, { id: c.subId, body: UPS })).code, 404, r);
  assert.equal(await pageProps("seller/orders/[id]", { id: c.subId }), "404");
  // Signed out.
  as(null);
  assert.equal((await ship(c)).code, 401);
  assert.match(await pageProps("seller/orders/[id]", { id: c.subId }), /^\/signin/);
  // An order that was never paid isn't an order yet.
  const g = gateway();
  const own = await shop();
  const { orderId } = await start(buyer, [[await own.listing(), 1]], g.gw);
  const unpaid = (await order(orderId)).subOrders[0].id;
  as(own.owner);
  assert.equal((await api(SELLER + "ship", { id: unpaid, body: UPS })).code, 404);
  assert.equal(await pageProps("seller/orders/[id]", { id: unpaid }), "404");
  assert.doesNotMatch(await pageProps("seller/orders/index", { query: { view: "all" } }), new RegExp(unpaid));
});

test("the buyer's \"I received it\": only their own order, only once it has shipped, and the payout wait still runs", { skip }, async () => {
  const c = await sold({ tier: "TRUSTED", activatedDaysAgo: 300 });
  const press = (who, id = c.orderId, subOrderId = c.subId) => { as(who); return api("market/orders/[id]/received", { id, body: { subOrderId } }); };
  assert.equal((await press(buyer)).code, 409, "not shipped yet");
  as(c.s.owner);
  await ship(c);
  assert.equal((await press(stranger)).code, 404);
  assert.equal((await press(c.s.owner)).code, 404);
  as(null);
  assert.equal((await api("market/orders/[id]/received", { id: c.orderId, body: { subOrderId: c.subId } })).code, 401);
  // Someone else's order id with this part's id doesn't work either.
  const d = await sold({ who: stranger });
  assert.equal((await press(stranger, d.orderId, c.subId)).code, 404);
  assert.equal((await row(c.subId)).status, "SHIPPED");
  as(buyer);
  assert.equal((await api("market/orders/[id]/received", { id: c.orderId, body: {} })).code, 400);
  assert.equal((await api("market/orders/[id]/received", { id: c.orderId, body: { subOrderId: c.subId, other: 1 } })).code, 400);

  assert.deepEqual((await press(buyer)).body, { state: "delivered" });
  const sub = await row(c.subId);
  assert.deepEqual([sub.status, sub.deliveredBy], ["DELIVERED", "BUYER"]);
  assert.ok(sub.deliveredAt);
  assert.equal(sub.payoutEligibleAt.getTime(), sub.deliveredAt.getTime() + 7 * DAY, "the 7-day wait starts now");
  assert.equal(sub.completedAt, null);
  assert.deepEqual((await press(buyer)).body, { state: "already" });
  assert.equal((await audits(c.subId, "market.suborder.delivered")).length, 1);
  // The seller is told, the buyer isn't told what they just did.
  assert.equal(await db.notification.count({ where: { userId: c.s.owner.id, type: "MARKET_ORDER_DELIVERED", link: "/account/seller/orders/" + c.subId } }), 1);
  assert.equal(await db.notification.count({ where: { userId: buyer.id, type: "MARKET_ORDER_DELIVERED", link: "/account/market-orders/" + c.orderId } }), 0);
});

test("the buyer's order page shows the tracking and the button, and the button goes once it is delivered", { skip }, async () => {
  const c = await sold();
  as(buyer);
  assert.doesNotMatch(await pageProps("market-orders/[id]", { id: c.orderId }), /I received it|Tracking number/);
  assert.match(await pageProps("market-orders/[id]", { id: c.orderId }), /Tracking will show up here once it ships/);
  as(c.s.owner);
  await ship(c);
  as(buyer);
  const html = await pageProps("market-orders/[id]", { id: c.orderId });
  assert.match(html, /UPS, tracking number <span[^>]*>1Z999AA10123456784/);
  assert.match(html, /I received it/);
  assert.doesNotMatch(html, /Hidden Lane/);
  await fulfil.markReceivedByBuyer({ orderId: c.orderId, subOrderId: c.subId, buyerId: buyer.id, by: { actor: { id: buyer.id, email: buyer.email }, ip: null } });
  const done = await pageProps("market-orders/[id]", { id: c.orderId });
  assert.match(done, /Delivered/);
  assert.doesNotMatch(done, /I received it/);
});

test("automatic delivery: day 13 waits, day 14 delivers, and it can run twice", { skip }, async () => {
  const c = await sold({ tier: "NEW", activatedDaysAgo: 5 });
  const t0 = new Date(Date.now() - (500 + Math.floor(Math.random() * 100)) * DAY);
  await fulfil.shipSubOrder({ subOrderId: c.subId, sellerId: c.s.seller.id, input: UPS, by: { actor: { id: c.s.owner.id, email: c.s.owner.email }, ip: null }, now: t0 });
  const run = (days, ms = 0) => auto.runAutoDelivery({ now: new Date(t0.getTime() + days * DAY + ms), limit: 200 });
  await run(13);
  assert.equal((await row(c.subId)).status, "SHIPPED", "day 13");
  await run(14, -1);
  assert.equal((await row(c.subId)).status, "SHIPPED", "a millisecond short of day 14");
  const report = await run(14);
  assert.ok(report.delivered >= 1);
  const sub = await row(c.subId);
  assert.deepEqual([sub.status, sub.deliveredBy], ["DELIVERED", "AUTO"]);
  assert.equal(sub.deliveredAt.getTime(), t0.getTime() + 14 * DAY);
  // A new seller (under 90 days old) waits 14 days in all, counted from delivery.
  assert.equal(sub.payoutEligibleAt.getTime(), sub.deliveredAt.getTime() + 14 * DAY);
  // Running it again changes nothing.
  const again = await run(30);
  assert.equal(again.delivered, 0);
  assert.equal((await row(c.subId)).deliveredAt.getTime(), sub.deliveredAt.getTime());
  const [log] = await audits(c.subId, "market.suborder.delivered");
  assert.deepEqual([log.actorEmail, log.metadata.deliveredBy], ["system:market", "AUTO"]);
  assert.equal((await audits(c.subId, "market.suborder.delivered")).length, 1);
});

test("automatic delivery uses its own setting, skips held orders, is bounded, and never asks Stripe", { skip }, async () => {
  const t0 = new Date(Date.now() - 700 * DAY);
  const by = (c) => ({ actor: { id: c.s.owner.id, email: c.s.owner.email }, ip: null });
  const [a, b, held] = [await sold({ tier: "TOP", activatedDaysAgo: 400 }), await sold({ tier: "TOP", activatedDaysAgo: 400 }), await sold({ tier: "TOP", activatedDaysAgo: 400 })];
  for (const c of [a, b, held]) await fulfil.shipSubOrder({ subOrderId: c.subId, sellerId: c.s.seller.id, input: UPS, by: by(c), now: t0 });
  const hold = await db.marketPayoutHold.create({ data: { subOrderId: held.subId, sellerId: held.s.seller.id, reason: "MANUAL", placedBy: "test" } });
  const now = new Date(t0.getTime() + 14 * DAY);
  let report = await auto.runAutoDelivery({ now, limit: 1 });
  assert.deepEqual([report.checked, report.delivered, report.more], [1, 1, true], "bounded");
  assert.ok(report.held >= 1);
  for (let i = 0; i < 100 && report.more; i++) report = await auto.runAutoDelivery({ now, limit: 1 });
  assert.deepEqual([(await row(a.subId)).status, (await row(b.subId)).status], ["DELIVERED", "DELIVERED"]);
  // The hold keeps it where it is, however many times this runs.
  assert.equal((await row(held.subId)).status, "SHIPPED");
  assert.ok((await auto.runAutoDelivery({ now, limit: 200 })).held >= 1);
  assert.equal((await row(held.subId)).status, "SHIPPED");
  await db.marketPayoutHold.update({ where: { id: hold.id }, data: { releasedAt: new Date(), releasedBy: "test" } });
  await auto.runAutoDelivery({ now, limit: 200 });
  const freed = await row(held.subId);
  assert.deepEqual([freed.status, freed.deliveredBy], ["DELIVERED", "AUTO"]);
  // A promoted seller waits the ordinary 7 days.
  assert.equal(freed.payoutEligibleAt.getTime(), freed.deliveredAt.getTime() + 7 * DAY);
  // Its own setting decides, not a return window or anything else.
  await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "10" } });
  try {
    const c = await sold({ tier: "TOP", activatedDaysAgo: 400 });
    await fulfil.shipSubOrder({ subOrderId: c.subId, sellerId: c.s.seller.id, input: UPS, by: by(c), now: t0 });
    await auto.runAutoDelivery({ now: new Date(t0.getTime() + 9 * DAY), limit: 200 });
    assert.equal((await row(c.subId)).status, "SHIPPED");
    await auto.runAutoDelivery({ now: new Date(t0.getTime() + 10 * DAY), limit: 200 });
    assert.equal((await row(c.subId)).status, "DELIVERED");
  } finally {
    await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "14" } });
  }
  // A missing rule stops it with a plain message, and doesn't guess.
  await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "soon" } });
  try {
    await assert.rejects(auto.runAutoDelivery({ now }), /Automatic delivery/);
  } finally {
    await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "14" } });
  }
});

test("the payout date is worked out once, and later changes don't move it", { skip }, async () => {
  const fresh = await sold({ tier: "NEW", activatedDaysAgo: 20 });
  const promoted = await sold({ tier: "TRUSTED", activatedDaysAgo: 120 });
  const long = await sold({ tier: "NEW", activatedDaysAgo: 120 });
  const termed = await sold({ tier: "TRUSTED", activatedDaysAgo: 120 });
  // This order was sold under terms with a 3-day wait. The lines are locked against changes, so switch the lock off for this one statement.
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
    await tx.$executeRawUnsafe(`UPDATE "MarketOrderLine" SET "termsSnapshot" = jsonb_set("termsSnapshot", '{terms,payoutDelayDays}', '3') WHERE "subOrderId" = '${termed.subId}'`);
  });
  const all = [fresh, promoted, long, termed];
  for (const c of all) { as(c.s.owner); await ship(c); }
  for (const c of all) {
    as(buyer);
    assert.equal((await api("market/orders/[id]/received", { id: c.orderId, body: { subOrderId: c.subId } })).code, 200);
  }
  const days = async (c) => { const r = await row(c.subId); return (r.payoutEligibleAt.getTime() - r.deliveredAt.getTime()) / DAY; };
  assert.deepEqual(await Promise.all(all.map(days)), [14, 7, 7, 3]);
  const before = await Promise.all(all.map(async (c) => (await row(c.subId)).payoutEligibleAt.getTime()));
  const saved = await db.setting.findMany({ where: { key: { startsWith: "market.rules." } } });
  try {
    for (const [k, v] of [["payoutDelayDays", "30"], ["newSellerDelayDays", "60"], ["newSellerPeriodDays", "0"]]) await db.setting.update({ where: { key: "market.rules." + k }, data: { value: v } });
    await db.seller.update({ where: { id: promoted.s.seller.id }, data: { tier: "NEW", activatedAt: new Date() } });
    await db.seller.update({ where: { id: fresh.s.seller.id }, data: { tier: "TOP" } });
    await auto.runAutoDelivery({ now: new Date(), limit: 200 });
    assert.deepEqual(await Promise.all(all.map(async (c) => (await row(c.subId)).payoutEligibleAt.getTime())), before);
  } finally {
    for (const s of saved) await db.setting.update({ where: { key: s.key }, data: { value: s.value } });
  }
});

test("completing: only a delivered order whose wait is over and that has no hold", { skip }, async () => {
  const c = await sold({ tier: "TRUSTED", activatedDaysAgo: 300 });
  as(c.s.owner);
  await ship(c);
  const complete = (now) => fulfil.completeSubOrder({ subOrderId: c.subId, now });
  assert.equal(await complete(new Date()), "wrong_status");
  as(buyer);
  await api("market/orders/[id]/received", { id: c.orderId, body: { subOrderId: c.subId } });
  const { payoutEligibleAt } = await row(c.subId);
  assert.equal(await complete(new Date(payoutEligibleAt.getTime() - 1)), "not_yet");
  const hold = await db.marketPayoutHold.create({ data: { subOrderId: c.subId, sellerId: c.s.seller.id, reason: "CHARGEBACK", refId: "dp_" + rnd(), placedBy: "test" } });
  assert.equal(await complete(payoutEligibleAt), "held");
  await db.marketPayoutHold.update({ where: { id: hold.id }, data: { releasedAt: new Date() } });
  assert.equal(await complete(payoutEligibleAt), "completed");
  assert.equal(await complete(payoutEligibleAt), "wrong_status", "twice");
  const sub = await row(c.subId);
  assert.deepEqual([sub.status, sub.completedAt?.getTime()], ["COMPLETED", payoutEligibleAt.getTime()]);
  assert.equal((await audits(c.subId, "market.suborder.completed")).length, 1);
});

test("an admin marks a shipped order delivered with a reason, and nobody else can", { skip }, async () => {
  const c = await sold();
  const D = "admin/market/orders/[id]/delivered";
  as(admin);
  assert.equal((await api(D, { id: c.orderId, body: { subOrderId: c.subId, reason: "Phoned the buyer" } })).code, 409, "not shipped yet");
  as(c.s.owner);
  await ship(c);
  for (const who of [c.s.owner, buyer, null]) { as(who); assert.equal((await api(D, { id: c.orderId, body: { subOrderId: c.subId, reason: "Phoned the buyer" } })).code, 403); }
  as(admin);
  for (const body of [{ subOrderId: c.subId }, { subOrderId: c.subId, reason: "" }, { subOrderId: c.subId, reason: "no" }, { subOrderId: c.subId, reason: "  ok  " }, { subOrderId: c.subId, reason: "x".repeat(501) }, { reason: "Phoned the buyer" }]) {
    assert.equal((await api(D, { id: c.orderId, body })).code, 400, JSON.stringify(body).slice(0, 60));
  }
  assert.equal((await api(D, { id: (await sold()).orderId, body: { subOrderId: c.subId, reason: "Phoned the buyer" } })).code, 404, "a part of another order");
  assert.equal((await row(c.subId)).status, "SHIPPED");
  // The admin page offers it for a shipped part.
  const view = (await api("admin/market/orders/[id]/index", { id: c.orderId, method: "GET" })).body;
  const ui = loadServer("src/components/admin/market/ui.tsx", base);
  const mod = loadServer("src/pages/admin/market/orders/[id].tsx", {
    ...base, "@/lib/market/admin-page": {}, "@/components/admin/market/ui": { ...ui, useApi: () => ({ state: { status: "ready", data: view }, reload() {} }) },
    "next/router": { useRouter: () => ({ query: { id: c.orderId }, isReady: true }) },
  });
  const html = () => renderToStaticMarkup(React.createElement(mod.default, { isSuper: false, market: { on: true, locked: false, environment: "Preview" } }));
  assert.match(html(), /Shipped .* with UPS, tracking number 1Z999AA10123456784.*Mark as delivered/s);
  assert.equal((await api(D, { id: c.orderId, body: { subOrderId: c.subId, reason: "  Phoned the buyer, a@b.com  " } })).body.state, "delivered");
  const sub = await row(c.subId);
  assert.deepEqual([sub.status, sub.deliveredBy], ["DELIVERED", "ADMIN"]);
  // This shop has no start date, so it can't be shown to be past the new-seller period.
  assert.equal(sub.payoutEligibleAt.getTime(), sub.deliveredAt.getTime() + 14 * DAY);
  const [log] = await audits(c.subId, "market.suborder.delivered");
  assert.deepEqual([log.actorId, log.metadata.deliveredBy, log.metadata.reason], [admin.id, "ADMIN", "Phoned the buyer, [redacted]"]);
  assert.deepEqual((await api(D, { id: c.orderId, body: { subOrderId: c.subId, reason: "Phoned the buyer" } })).body, { state: "already" });
  const after = (await api("admin/market/orders/[id]/index", { id: c.orderId, method: "GET" })).body;
  Object.assign(view, after);
  assert.match(html(), /Delivered .*Our team marked it as delivered/s);
  assert.doesNotMatch(html(), /Mark as delivered/);
});

test("the admin Run now: audited, any admin, and it needs no Stripe", { skip }, async () => {
  const route = "admin/market/auto-delivery";
  for (const who of [buyer, null]) { as(who); assert.equal((await api(route)).code, 403); }
  as(admin);
  assert.equal((await api(route, { method: "GET" })).code, 405);
  const r = await api(route);
  assert.equal(r.code, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ["checked", "delivered", "failed", "held", "more"]);
  assert.ok((await db.auditLog.count({ where: { action: "market.auto_delivery.run", actorId: admin.id } })) >= 1);
  await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "" } });
  try {
    const bad = await api(route);
    assert.equal(bad.code, 503);
    assert.match(bad.body.error, /Automatic delivery/);
  } finally {
    await db.setting.update({ where: { key: "market.rules.autoDeliveryDays" }, data: { value: "14" } });
  }
});

test("the seller's list and home show real orders, with a handling warning and no auto-cancel", { skip }, async () => {
  const c = await sold({ handlingDays: 2 });
  const fine = await sold({ s: c.s, handlingDays: 30 });
  await db.marketOrder.updateMany({ where: { id: c.orderId }, data: { paidAt: new Date(Date.now() - 10 * DAY) } });
  as(c.s.owner);
  const home = await pageProps("seller/index");
  assert.match(home, /2 orders are waiting to ship/);
  assert.doesNotMatch(home, /No sales yet/);
  const list = await pageProps("seller/orders/index");
  assert.match(list, /To ship \(2\)/);
  assert.equal((list.match(/data-testid="handling-chip"/g) ?? []).length, 1);
  assert.match(list, /Past your handling time/);
  await ship(c);
  const after = await pageProps("seller/orders/index", { query: { view: "todo" } });
  assert.equal((after.match(/data-testid="seller-order"/g) ?? []).length, 1);
  assert.match(await pageProps("seller/orders/index", { query: { view: "all" } }), /All orders \(2\)/);
  assert.match(await pageProps("seller/index"), /1 order is waiting to ship/);
  // Nothing cancels a late order.
  assert.equal((await row(fine.subId)).status, "PAID");
  // The detail page shows the address, the form and no fees.
  const detail = await pageProps("seller/orders/[id]", { id: fine.subId });
  assert.match(detail, /Sam Buyer/);
  assert.match(detail, /12 Hidden Lane/);
  assert.match(detail, /Mark as shipped/);
  assert.doesNotMatch(detail, /commission|processing|our fee|platform/i);
});
