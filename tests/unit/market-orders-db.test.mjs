// The order pages, their APIs and the test payments, against a real, throwaway
// Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connect, db, disconnect, order, quiet, shop, skip, start, stubs, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

let base, gw, buyer, stranger, admin;
/** Who is asking, and whether the site has the market on and simulated Stripe. Each test sets what it needs. */
const site = { session: null, on: true, mode: "simulated", down: false };

before(async () => {
  await connect();
  if (skip) return;
  const money = await loadTs("src/lib/market/gateway/simulated-core.ts");
  const { settingStore } = loadServer("src/lib/market/gateway/simulated.ts", stubs);
  gw = money.createSimulatedGateway(settingStore(db), async () => {});
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/", replace() {}, isReady: true }) },
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
    "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: true }), getClientIp: () => "1.2.3.4" },
    "@/lib/market/flags": { getMarketFlags: async () => ({ stripeMode: site.mode }), isMarketEnabled: async () => site.on, marketEnv: () => ({}) },
    "@/lib/market/gateway": { getGateway: async () => { if (site.down) throw new Error("down"); return site.mode === "simulated" ? gw : { kind: "live" }; } },
  };
  [buyer, stranger] = [await user(), await user()];
  admin = { ...(await user()), adminRole: "ADMIN" };
});
after(disconnect);
const as = (u, over = {}) => Object.assign(site, { session: u, on: true, mode: "simulated", down: false }, over);

const placed = async (who = buyer) => {
  const s = await shop();
  return { s, orderId: (await start(who, [[await s.listing(), 1]], gw)).orderId };
};
async function api(route, { id, method = "POST", body, query = {} } = {}) {
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, query: { ...(id ? { id } : {}), ...query }, body, headers: {}, socket: {} }, res));
  return res;
}
/** Runs a page's server half, and gives back its redirect, "404" or the HTML it draws. */
async function page(file, { id, query = {} } = {}) {
  const mod = loadServer("src/pages/account/market-orders/" + file + ".tsx", base);
  const r = await quiet(() => mod.getServerSideProps({ req: {}, res: { setHeader() {} }, params: { id }, query, resolvedUrl: "/account/market-orders" + (id ? "/" + id : "") }));
  if (r.notFound) return "404";
  if (r.redirect) return r.redirect.destination;
  JSON.stringify(r.props);
  return renderToStaticMarkup(React.createElement(mod.default, r.props));
}
/** Draws an admin page as it looks once its data has loaded. */
async function adminPage(file, data, query) {
  const ui = loadServer("src/components/admin/market/ui.tsx", base);
  const mod = loadServer("src/pages/admin/market/orders/" + file + ".tsx", {
    ...base, "@/components/layout/AdminLayout": { AdminLayout: ({ children }) => children }, "@/lib/market/admin-page": {},
    "@/components/admin/market/ui": { ...ui, useApi: () => ({ state: { status: "ready", data }, reload() {} }) },
    "next/router": { useRouter: () => ({ query, isReady: true }) },
  });
  return renderToStaticMarkup(React.createElement(mod.default, { isSuper: false, market: { on: true, locked: false, environment: "Preview" } }));
}
const SIM = "market/orders/[id]/simulate-payment";
const ADMIN = "admin/market/orders/[id]/";

test("a buyer pays for a test order and sees it, with nothing about fees or earnings", { skip }, async () => {
  const { s, orderId } = await placed();
  as(buyer);
  const waiting = await page("[id]", { id: orderId, query: { checkout: "success" } });
  assert.match(waiting, /Your test order is ready to pay/);
  assert.match(waiting, /Simulate payment/);
  // The address says success, but Stripe doesn't, so it isn't paid.
  assert.equal((await order(orderId)).status, "PENDING");
  assert.deepEqual((await api(SIM, { id: orderId, body: {} })).body, { state: "paid" });
  const html = await page("[id]", { id: orderId, query: { checkout: "success" } });
  assert.match(html, /Thanks for your order/);
  assert.ok(html.includes(s.seller.displayName) && html.includes("$60.00"));
  assert.doesNotMatch(html, /Simulate payment|fee|earn|commission|net|terms|50\.46/i);
  assert.match(await page("index"), new RegExp(orderId));
  assert.equal(await db.auditLog.count({ where: { action: "market.simulated.payment", resourceId: orderId } }), 1);
  assert.equal((await api(SIM, { id: orderId, body: {} })).code, 409);
});

test("coming back records a payment the webhook never told us about, and a guess at the address doesn't", { skip }, async () => {
  const { orderId } = await placed();
  const o = await order(orderId);
  const { paySimulatedSession } = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  const { settingStore } = loadServer("src/lib/market/gateway/simulated.ts", stubs);
  await paySimulatedSession(settingStore(db), { sessionId: o.payments[0].stripeCheckoutSessionId, transferGroup: o.transferGroup });
  // Stripe is down: say so, and change nothing.
  as(buyer, { down: true });
  assert.match(await page("[id]", { id: orderId, query: { checkout: "success" } }), /couldn&#x27;t check your payment/);
  as(stranger);
  assert.equal(await page("[id]", { id: orderId, query: { checkout: "success" } }), "404");
  as(null);
  assert.match(await page("[id]", { id: orderId }), /^\/signin\?callbackUrl=/);
  assert.equal((await order(orderId)).status, "PENDING");
  // The marketplace is off by the time they're back.
  as(buyer, { on: false });
  assert.match(await page("[id]", { id: orderId, query: { checkout: "success" } }), /Thanks for your order/);
  assert.equal((await order(orderId)).status, "PAID");
});

test("the market off: the list stays for people with orders and is a 404 for everyone else", { skip }, async () => {
  await placed();
  as(buyer, { on: false });
  assert.match(await page("index"), /market-order/);
  const newcomer = await user();
  for (const who of [newcomer, null]) { as(who, { on: false }); assert.equal(await page("index"), "404"); }
  as(newcomer);
  assert.match(await page("index"), /haven&#x27;t ordered anything yet/);
  as(null);
  assert.match(await page("index"), /^\/signin/);
  const nav = async (who, on) => { as(who, { on }); return (await api("account/seller-nav", { method: "GET" })).body; };
  assert.deepEqual([await nav(buyer, false), await nav(buyer, true), await nav(newcomer, true), await nav(null, true)], [{ show: false, orders: true, cases: false, bookings: false }, { show: false, orders: true, cases: true, bookings: false }, { show: false, orders: false, cases: false, bookings: false }, { show: false, orders: false, cases: false, bookings: false }]);
});

test("test payments: only your own order, only while it waits, and only with the simulated Stripe", { skip }, async () => {
  const { orderId } = await placed();
  as(stranger);
  assert.equal((await api(SIM, { id: orderId, body: {} })).code, 404);
  as(null);
  assert.equal((await api(SIM, { id: orderId, body: {} })).code, 401);
  as(buyer);
  assert.equal((await api(SIM, { id: orderId, body: { amountCents: 1 } })).code, 400);
  assert.equal((await api(SIM, { id: orderId, method: "GET" })).code, 405);
  for (const over of [{ mode: "test" }, { down: true }]) {
    as(buyer, over);
    assert.equal((await api(SIM, { id: orderId, body: {} })).code, 404);
    as(admin, over);
    assert.equal((await api(ADMIN + "simulate", { id: orderId, body: { action: "pay" } })).code, 404);
  }
  const saved = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  try { as(buyer); assert.equal((await api(SIM, { id: orderId, body: {} })).code, 404); } finally { if (saved === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved; }
  assert.equal((await order(orderId)).status, "PENDING");
  // An order that ended can be paid late by an admin, never by the buyer.
  await db.marketPayment.updateMany({ where: { orderId }, data: { status: "EXPIRED" } });
  await db.marketOrder.update({ where: { id: orderId }, data: { status: "EXPIRED" } });
  as(buyer);
  assert.equal((await api(SIM, { id: orderId, body: {} })).body.code, "checkout_ended");
  as(admin);
  assert.equal((await api(ADMIN + "simulate", { id: orderId, body: { action: "pay" } })).code, 200);
  as(buyer);
  assert.match(await page("[id]", { id: orderId }), /Your payment came in too late/);
  as(admin);
  const review = (await api("admin/market/orders/index", { method: "GET", query: { view: "review" } })).body;
  const row = review.orders.find((o) => o.id === orderId);
  assert.deepEqual([row.late, row.holds], [true, 1]);
});

test("admin: a pending fee is settled by opening the order, the breakdown adds up, and the address stays out", { skip }, async () => {
  const { orderId } = await placed();
  as(stranger);
  for (const r of ["index", "check", "simulate"]) assert.equal((await api(ADMIN + r, { id: orderId, method: r === "index" ? "GET" : "POST", body: { action: "pay" } })).code, 403, r);
  assert.equal((await api("admin/market/orders/index", { method: "GET" })).code, 403);
  as(admin);
  assert.deepEqual((await api(ADMIN + "check", { id: orderId })).body, { payment: "not_paid", fee: "not_paid" });
  await api(ADMIN + "simulate", { id: orderId, body: { action: "pay_fee_pending" } });
  await db.marketOrder.update({ where: { id: orderId }, data: { shippingAddress: { line1: "12 Hidden Lane" } } });
  const view = async () => (await api(ADMIN + "index", { id: orderId, method: "GET" })).body;
  let v = await view();
  assert.deepEqual([v.canSimulate, v.order.payments[0].processingFeeCents, v.order.subOrders[0].sellerNetCents, v.order.journals.length], [true, null, 5250, 1]);
  assert.deepEqual((await api(ADMIN + "check", { id: orderId })).body, { payment: "already_paid", fee: "pending" });
  assert.equal(await db.auditLog.count({ where: { action: "market.order.checked", resourceId: orderId, actorId: admin.id } }), 2);
  // Stripe reports the fee, and nothing here asked it to be settled but opening the page.
  const { reportSimulatedFee } = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  const { settingStore } = loadServer("src/lib/market/gateway/simulated.ts", stubs);
  await reportSimulatedFee(settingStore(db), v.order.payments[0].stripePaymentIntentId);
  v = await view();
  const [part] = v.order.subOrders;
  assert.deepEqual([v.order.payments[0].processingFeeCents, part.sellerNetCents, part.lines[0].netCents, part.shippingNetCents, v.order.journals.length], [204, 5046, 4046, 1000, 2]);
  assert.doesNotMatch(JSON.stringify(v), /Hidden Lane|shippingAddress|termsSnapshot/);
  for (const action of ["dispute", "refund"]) assert.equal((await api(ADMIN + "simulate", { id: orderId, body: { action } })).code, 200, action);
  v = await view();
  assert.deepEqual(v.order.subOrders[0].holds.map((h) => h.reason).sort(), ["CHARGEBACK", "SELLER_REVIEW"]);
  assert.match(v.order.reviewReason, /Stripe Dashboard/);
  const list = (await api("admin/market/orders/index", { method: "GET", query: { view: "review" } })).body;
  assert.match(await adminPage("[id]", v, { id: orderId }), /This order needs a look.*Test tools.*\$50\.46.*Payment disputed.*Processing fee/s);
  assert.match(await adminPage("index", list, {}), new RegExp(orderId));
  assert.equal((await api(ADMIN + "index", { id: "nope", method: "GET" })).code, 404);
});

test("a payment we couldn't match: the buyer reads that we have it, and an admin can resend emails", { skip }, async () => {
  const { orderId } = await placed();
  const { UNRECORDED_PAYMENT } = loadServer("src/lib/market/order-text.ts", base);
  await db.marketOrder.update({ where: { id: orderId }, data: { reviewReason: UNRECORDED_PAYMENT + " Internal detail." } });
  as(buyer);
  const html = await page("[id]", { id: orderId, query: { checkout: "success" } });
  assert.match(html, /We&#x27;ve received your payment and are checking your order/);
  assert.doesNotMatch(html, /Internal detail|Waiting for payment|To pay|Simulate payment/);
  assert.match(await page("index"), /Checking your payment/);
  as(admin);
  const { body } = await api(ADMIN + "index", { id: orderId, method: "GET" });
  assert.doesNotMatch(await adminPage("[id]", body, { id: orderId }), /Retry notifications/);
  body.order.notifications = [{ id: "n1", kind: "BUYER_ORDER_PAID", attempts: 2 }];
  assert.match(await adminPage("[id]", body, { id: orderId }), /Order confirmation to the buyer, tried 2 times.*Retry notifications/s);
});

test("the guards: a buyer's own order, and a seller's own paid part", { skip }, async () => {
  const guards = loadServer("src/lib/market/participant.ts", base);
  const ask = async (fn, ...args) => { const res = { code: 200, status(c) { this.code = c; return this; }, json() { return this; } }; const got = await fn({ query: {} }, res, ...args); return got ? "ok" : res.code; };
  const { s, orderId } = await placed();
  const subId = (await order(orderId)).subOrders[0].id;
  as(buyer, { on: false });
  assert.deepEqual([await ask(guards.requireOrderBuyer, orderId), await ask(guards.requireOrderBuyer, null)], ["ok", 404]);
  as(s.owner, { on: false });
  assert.equal(await ask(guards.requireOrderBuyer, orderId), 404);
  // Not until it's paid.
  assert.equal(await ask(guards.requireSubOrderSeller, subId), 404);
  await db.marketOrder.update({ where: { id: orderId }, data: { status: "PAID", paidAt: new Date() } });
  assert.equal(await ask(guards.requireSubOrderSeller, subId), "ok");
  const helper = await user();
  await db.sellerMember.create({ data: { sellerId: s.seller.id, userId: helper.id, role: "STAFF" } });
  as(helper);
  assert.deepEqual([await ask(guards.requireSubOrderSeller, subId), await ask(guards.requireSubOrderSeller, subId, { minRole: "MANAGER" })], ["ok", 403]);
  as((await shop()).owner);
  assert.equal(await ask(guards.requireSubOrderSeller, subId), 404);
  await db.seller.update({ where: { id: s.seller.id }, data: { status: "SUSPENDED" } });
  as(s.owner);
  assert.deepEqual([await ask(guards.requireSubOrderSeller, subId), await ask(guards.requireSubOrderSeller, subId, { statuses: ["ACTIVE", "SUSPENDED"] })], [403, "ok"]);
  as(null);
  assert.deepEqual([await ask(guards.requireOrderBuyer, orderId), await ask(guards.requireSubOrderSeller, subId)], [401, 401]);
});

test("existingRecords skips the marketplace switch and nothing else", { skip }, async () => {
  const { sellerRequest } = loadServer("src/lib/market/seller-api.ts", base);
  const { loadSellerPage } = loadServer("src/lib/market/seller-page.ts", base);
  const ask = async (opts) => { const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json() { return this; } }; return (await sellerRequest({ method: "GET", query: {}, headers: {}, socket: {} }, res, opts)) ? "ok" : res.code; };
  const open = async (opts) => { const r = await loadSellerPage({ req: {}, res: { setHeader() {} }, query: {}, resolvedUrl: "/x" }, opts); return "seller" in r ? "ok" : r.stop.notFound ? 404 : "redirect"; };
  const { owner } = await shop();
  as(owner, { on: false });
  assert.deepEqual([await ask(), await ask({ existingRecords: true }), await open(), await open({ existingRecords: true })], [404, "ok", 404, "ok"]);
  as(await user(), { on: false });
  assert.deepEqual([await ask({ existingRecords: true }), await open({ existingRecords: true })], [404, 404]);
  as(null, { on: false });
  assert.deepEqual([await ask({ existingRecords: true }), await open({ existingRecords: true })], [401, "redirect"]);
});
