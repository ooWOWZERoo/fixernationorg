// What happens when a payment can't simply be recorded, and messages that have to
// survive a crash. Runs against a real, throwaway Postgres: see _market-db.mjs.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { connect, db, disconnect, gateway, lib, mails, order, promo, quiet, rnd, shop, skip, start, stubs, user, variant } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

let finalize, webhook, sim, notify, views, admin;
before(async () => {
  await connect();
  if (skip) return;
  finalize = loadServer("src/lib/market/finalize.ts", stubs).finalizeMarketPayment;
  webhook = loadServer("src/lib/market/webhook.ts", stubs).handleMarketEvent;
  notify = loadServer("src/lib/market/order-notify.ts", stubs);
  views = loadServer("src/lib/market/order-views.ts", stubs);
  sim = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  admin = await db.user.create({ data: { email: "admin-" + rnd() + "@example.test", name: "Admin", adminRole: "ADMIN" } });
});
after(disconnect);

/** A saved checkout from two sellers, not paid yet. */
async function open(over) {
  const [a, b, buyer, g] = [await shop(), await shop(), await user(), gateway()];
  const variantId = await a.listing();
  const { orderId } = await start(buyer, [[variantId, 1], [await b.listing(), 1]], g.gw, over);
  const o = await order(orderId);
  return { a, b, buyer, g, orderId, variantId, sessionId: o.payments[0].stripeCheckoutSessionId, paymentId: o.payments[0].id, transferGroup: o.transferGroup };
}
const pay = (c, opts) => sim.paySimulatedSession(c.g.store, { sessionId: c.sessionId, transferGroup: c.transferGroup, ...opts });
const overdue = (c) => db.marketPayment.update({ where: { id: c.paymentId }, data: { expiresAt: new Date(Date.now() - 1000) } });
const end = (c, status = "EXPIRED") => db.$transaction([
  db.marketPayment.updateMany({ where: { orderId: c.orderId }, data: { status } }), db.marketOrder.update({ where: { id: c.orderId }, data: { status } }),
  db.marketSubOrder.updateMany({ where: { orderId: c.orderId }, data: { status: "CANCELED" } }),
]);
const sweep = (c, gw) => quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => gw, limit: 50, variantIds: [c.variantId] }));
const holds = (c) => db.marketPayoutHold.findMany({ where: { subOrder: { orderId: c.orderId } } });
const alerts = (c) => db.notification.count({ where: { userId: admin.id, link: "/admin/market/orders/" + c.orderId } });
const audits = (c, action) => db.auditLog.count({ where: { resourceId: c.orderId, action } });
const emails = (c) => db.marketNotification.findMany({ where: { orderId: c.orderId }, orderBy: { kind: "asc" } });
const completed = (c) => ({ id: "evt_" + rnd(), type: "checkout.session.completed", data: { object: { id: c.sessionId, metadata: { marketOrderId: c.orderId } } } });
/** The same gateway with a wrong quantity on the first line. */
const wrongLines = (c) => ({ ...c.g.gw, listCheckoutLineItems: async (id) => (await c.g.gw.listCheckoutLineItems(id)).map((l, i) => (i ? l : { ...l, quantity: 2 })) });

/** Posts an event to the real webhook route, with the real marketplace code behind it. */
async function route(type, object, getGateway) {
  const nothing = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? true : () => {}) });
  const event = { id: "evt_" + rnd(), type, livemode: false, data: { object } };
  const handler = loadServer("src/pages/api/webhooks/stripe.ts", {
    ...stubs, "@/lib/stripe": { getStripe: () => ({ webhooks: { constructEvent: () => event } }) }, "@/lib/market/gateway": { getGateway },
    ...Object.fromEntries(["book-cart-fulfillment", "template-engine", "emails/membership", "automation", "trial-automation", "contacts", "book-orders", "commission", "analytics/track-outcome"].map((m) => ["@/lib/" + m, nothing])),
  }).default;
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json() { return this; }, send() { return this; }, end() { return this; } };
  const saved = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  try {
    await quiet(() => handler(Object.assign(Readable.from([Buffer.from("{}")]), { method: "POST", headers: { "stripe-signature": "s" } }), res));
  } finally { if (saved === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = saved; }
  return { code: res.code, claimed: await db.stripeEventLog.count({ where: { id: event.id } }) };
}

test("route: a book dispute isn't held up by abandoned market checkouts, and is retried only when it could be ours", { skip }, async () => {
  const waiting = await db.marketPayment.findMany({ where: { stripeCheckoutSessionId: { not: null }, stripeChargeId: null }, select: { id: true, stripeCheckoutSessionId: true } });
  await db.marketPayment.updateMany({ where: { id: { in: waiting.map((w) => w.id) } }, data: { stripeCheckoutSessionId: null } });
  const book = { id: "dp_1", charge: "ch_3Book", payment_intent: "pi_3Book", amount: 100 };
  const down = async () => { throw new Error("no key"); };
  const both = async (load) => [await route("charge.dispute.created", book, load), await route("refund.failed", book, load)];
  // Nothing else handles disputes, so a book's is marked as done here. Its refunds are left to the older code.
  const fine = [{ code: 200, claimed: 1 }, { code: 200, claimed: 0 }];
  const bookCharge = async () => ({ retrieveCharge: async () => ({ transferGroup: null }) });
  try {
    assert.deepEqual(await both(down), fine);
    const c = await open();
    await end(c);
    await db.$executeRaw`UPDATE "MarketPayment" SET "updatedAt" = now() - interval '25 hours' WHERE "id" = ${c.paymentId}`;
    assert.deepEqual(await both(down), fine);
    assert.deepEqual(await both(bookCharge), fine);
    // Closed a moment ago, or still open: it could have been paid.
    const again = [{ code: 500, claimed: 0 }, { code: 500, claimed: 0 }];
    await db.marketPayment.update({ where: { id: c.paymentId }, data: { status: "EXPIRED" } });
    assert.deepEqual(await both(down), again);
    await db.marketPayment.update({ where: { id: c.paymentId }, data: { status: "OPEN" } });
    assert.deepEqual(await both(down), again);
    assert.deepEqual(await both(async () => ({ retrieveCharge: async () => { throw new Error("Stripe is down"); } })), again);
    // A real charge while Stripe is simulated can't be ours. Neither can one from another group.
    assert.deepEqual(await both(async () => c.g.gw), fine);
    assert.deepEqual(await both(bookCharge), fine);
  } finally {
    for (const w of waiting) await db.marketPayment.update({ where: { id: w.id }, data: { stripeCheckoutSessionId: w.stripeCheckoutSessionId } });
  }
});

test("a paid checkout that doesn't match: held, noted and reported once, and still not recorded", { skip }, async () => {
  const c = await open();
  const { chargeId } = await pay(c);
  mails.length = 0;
  const bad = wrongLines(c);
  await overdue(c);
  const replies = await quiet(() => Promise.all([webhook(completed(c), async () => bad), webhook(completed(c), async () => bad), finalize(bad, c.sessionId).catch((e) => e.code)]));
  assert.deepEqual([replies[0].status, replies[1].status, replies[2]], [500, 500, "payment_mismatch"]);
  assert.deepEqual((await sweep(c, bad)).left, [{ orderId: c.orderId, reason: "paid_not_finished" }]);
  // Another reason the next time adds nothing.
  await quiet(() => finalize({ ...bad, retrieveCheckoutSession: async (id) => ({ ...(await c.g.gw.retrieveCheckoutSession(id)), currency: "eur" }) }, c.sessionId).catch(() => {}));
  const o = await order(c.orderId);
  assert.deepEqual([o.status, o.payments[0].status, o.payments[0].stripeChargeId, (await variant(c.variantId)).reservedQty], ["PENDING", "OPEN", chargeId, 1]);
  assert.match(o.reviewReason, /^Stripe took a payment for this order.*different quantity or price\.$/);
  assert.deepEqual((await holds(c)).map((h) => [h.reason, h.releasedAt]), [["SELLER_REVIEW", null], ["SELLER_REVIEW", null]]);
  assert.deepEqual([await alerts(c), await audits(c, "market.order.payment_unrecorded"), mails.length, (await emails(c)).length], [1, 1, 0, 0]);
  assert.equal(await db.marketLedgerEntry.count({ where: { orderId: c.orderId } }), 0);
  // The buyer hears that we have their money, and can't pay twice.
  await assert.rejects(start(c.buyer, [[c.variantId, 1]], bad), (e) => e.code === "earlier_order_paid" && e.status === 409);
  const seen = await views.loadBuyerOrder(c.orderId, c.buyer.id);
  assert.deepEqual([seen.checking, seen.late, "reviewReason" in seen], [true, false, false]);
  // An admin who releases the hold isn't overruled by the next try.
  await db.marketPayoutHold.updateMany({ where: { subOrder: { orderId: c.orderId } }, data: { releasedAt: new Date() } });
  await quiet(() => webhook(completed(c), async () => bad));
  assert.deepEqual([(await holds(c)).length, await alerts(c)], [2, 1]);
  // Once Stripe's answer fits, it goes through.
  assert.equal((await finalize(c.g.gw, c.sessionId)).state, "paid");
  assert.equal((await views.loadBuyerOrder(c.orderId, c.buyer.id)).checking, false);
});

test("the other refusals are flagged too, and an earlier note is kept", { skip }, async () => {
  const stock = await open();
  await pay(stock);
  await db.marketListingVariant.update({ where: { id: stock.variantId }, data: { reservedQty: 0 } });
  await assert.rejects(finalize(stock.g.gw, stock.sessionId), (e) => e.code === "stock_mismatch");
  const pages = await open();
  await pay(pages);
  await db.marketOrder.update({ where: { id: pages.orderId }, data: { reviewReason: "Look at this buyer." } });
  const more = Object.assign(new Error("This checkout has more lines than expected."), { code: "checkout_lines_incomplete" });
  await assert.rejects(finalize({ ...pages.g.gw, listCheckoutLineItems: async () => { throw more; } }, pages.sessionId));
  const state = await open();
  await pay(state);
  await db.marketOrder.update({ where: { id: state.orderId }, data: { status: "CANCELED" } });
  await assert.rejects(finalize(state.g.gw, state.sessionId), (e) => e.code === "order_not_pending");
  for (const c of [stock, pages, state]) assert.deepEqual([(await holds(c)).length, await alerts(c), (await order(c.orderId)).payments[0].status], [2, 1, "OPEN"]);
  assert.match((await order(pages.orderId)).reviewReason, /^Look at this buyer\.\nStripe took a payment/);
  // Their money is in it, so a canceled one still shows in the buyer's list.
  assert.equal((await views.loadBuyerOrders(state.buyer.id, 1)).orders[0].checking, true);
  // Stripe being slow or down isn't a reason to hold anything.
  const slow = await open();
  await pay(slow);
  await assert.rejects(finalize({ ...slow.g.gw, retrieveCheckoutSession: async (id) => ({ ...(await slow.g.gw.retrieveCheckoutSession(id)), latestChargeId: null }) }, slow.sessionId));
  assert.deepEqual([(await order(slow.orderId)).reviewReason, (await holds(slow)).length], [null, 0]);
});

test("a checkout that finished for free is flagged, canceled and gives its stock back", { skip }, async () => {
  const c = await open();
  const free = { ...c.g.gw, retrieveCheckoutSession: async (id) => ({ ...(await c.g.gw.retrieveCheckoutSession(id)), status: "complete", paymentStatus: "no_payment_required", amountTotalCents: 0 }) };
  await overdue(c);
  const r = await sweep(c, free);
  assert.deepEqual([r.released, r.paid, r.left], [1, 0, []]);
  assert.equal((await webhook(completed(c), async () => free)).status, 200);
  const o = await order(c.orderId);
  assert.deepEqual([o.status, o.payments[0].status, (await variant(c.variantId)).reservedQty, (await holds(c)).length, await alerts(c), await audits(c, "market.order.not_charged")], ["CANCELED", "CANCELED", 0, 2, 1, 1]);
  assert.match(o.reviewReason, /without charging anything/);
  assert.equal((await views.loadBuyerOrder(c.orderId, c.buyer.id)).checking, false);
});

test("a discount far from ours is recorded, held for every seller and reported once", { skip }, async () => {
  const c = await open({ promoCode: await promo("FLAT", "5") });
  await pay(c);
  const half = (l) => ({ ...l, amountDiscountCents: l.amountSubtotalCents / 2, amountTotalCents: l.amountSubtotalCents / 2 });
  const gw = {
    ...c.g.gw, listCheckoutLineItems: async (id) => (await c.g.gw.listCheckoutLineItems(id)).map(half),
    retrieveCheckoutSession: async (id) => ({ ...(await c.g.gw.retrieveCheckoutSession(id)), amountTotalCents: 6000, amountDiscountCents: 6000 }),
  };
  const states = (await Promise.all([finalize(gw, c.sessionId), finalize(gw, c.sessionId), finalize(gw, c.sessionId)])).map((r) => r.state);
  assert.equal(states.filter((s) => s === "paid").length, 1);
  assert.match((await order(c.orderId)).reviewReason, /different discount/);
  assert.deepEqual([(await holds(c)).map((h) => h.reason), await alerts(c)], [["SELLER_REVIEW", "SELLER_REVIEW"], 1]);
});

/** finalize() in a process that dies right after its first commit. */
function dyingFinalize() {
  const dying = new Proxy(db, { get: (t, k) => (k === "$transaction" ? async (...a) => { await t.$transaction(...a); throw new Error("process died"); } : t[k]) });
  return loadServer("src/lib/market/finalize.ts", { ...stubs, "@/lib/db": { db: dying } }).finalizeMarketPayment;
}

test("a crash right after the payment is saved loses no message, and nothing is said twice", { skip }, async () => {
  const c = await open();
  await pay(c);
  mails.length = 0;
  await assert.rejects(dyingFinalize()(c.g.gw, c.sessionId), /process died/);
  assert.deepEqual([(await order(c.orderId)).status, mails.length, (await emails(c)).map((e) => e.sentAt)], ["PAID", 0, [null, null, null]]);
  await Promise.all(Array.from({ length: 5 }, () => finalize(c.g.gw, c.sessionId)));
  assert.equal(mails.length, 3);
  await sweep(c, c.g.gw);
  assert.deepEqual(mails.map((m) => m.to).sort(), [c.buyer.email, c.a.owner.email, c.b.owner.email].sort());
  assert.equal(await db.notification.count({ where: { userId: { in: [c.buyer.id, c.a.owner.id, c.b.owner.id] } } }), 3);
  // A late payment has only notifications, and they're saved with it.
  const late = await open();
  await end(late);
  await pay(late, { evenIfEnded: true });
  await assert.rejects(dyingFinalize()(late.g.gw, late.sessionId), /process died/);
  await finalize(late.g.gw, late.sessionId);
  assert.deepEqual([await alerts(late), await db.notification.count({ where: { userId: late.buyer.id } })], [1, 1]);
});

test("the sweep sends what a crash left behind", { skip }, async () => {
  const c = await open();
  await pay(c);
  await assert.rejects(dyingFinalize()(c.g.gw, c.sessionId), /process died/);
  mails.length = 0;
  // Not while a visitor waits for a page.
  await quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => c.g.gw, limit: 50, variantIds: [c.variantId], stripeTimeoutMs: 1000 }));
  assert.equal(mails.length, 0);
  await sweep(c, c.g.gw);
  assert.equal(mails.length, 3);
});

test("email down: tried again later, not at once, and an admin can send it without waiting", { skip }, async () => {
  const c = await open();
  await pay(c);
  let up = false;
  const sent = [];
  const mailer = { sendTransactionalEmail: async (m) => { if (!up) throw Object.assign(new Error("could not reach " + m.to), { code: "ECONNREFUSED" }); sent.push(m.to); } };
  const over = { ...stubs, "@/lib/email": mailer };
  const orderId = c.orderId;
  const { sendPendingMarketNotifications: send } = loadServer("src/lib/market/order-notify.ts", over);
  assert.equal((await quiet(() => loadServer("src/lib/market/finalize.ts", over).finalizeMarketPayment(c.g.gw, c.sessionId))).state, "paid");
  const rows = await emails(c);
  assert.deepEqual(rows.map((r) => [r.attempts, r.sentAt, r.lastError]), Array(3).fill([1, null, "Error ECONNREFUSED"]));
  up = true;
  assert.deepEqual(await send({ orderId }), { sent: 0, failed: 0 });
  // After too many tries it waits for an admin.
  await db.marketNotification.updateMany({ where: { orderId }, data: { attempts: 6, nextAttemptAt: new Date(0) } });
  assert.deepEqual(await send({ orderId }), { sent: 0, failed: 0 });
  assert.equal((await views.loadAdminOrder(orderId)).notifications.length, 3);

  const api = async (role, id = orderId, method = "POST") => {
    const handler = loadServer("src/pages/api/admin/market/orders/[id]/notifications.ts", { ...over, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { ...admin, adminRole: role } }) } }).default;
    const res = { code: 200, setHeader() {}, status(n) { this.code = n; return this; }, json(b) { this.body = b; return this; } };
    await handler({ method, query: { id }, headers: {}, socket: {} }, res);
    return res;
  };
  assert.deepEqual([(await api("NONE")).code, (await api("ADMIN", orderId, "GET")).code, (await api("ADMIN", "nope")).code, sent.length], [403, 405, 404, 0]);
  const both = await Promise.all([api("ADMIN"), api("ADMIN")]);
  assert.equal(both[0].body.sent + both[1].body.sent, 3);
  assert.deepEqual([sent.length, (await api("ADMIN")).body, await audits(c, "market.order.notifications_retried")], [3, { sent: 0, failed: 0 }, 3]);
  assert.equal((await views.loadAdminOrder(orderId)).notifications.length, 0);
});

test("no address in a saved message", { skip }, async () => {
  const c = await open();
  await pay(c);
  const shipping = { name: "Pat Example", address: { line1: "12 Hidden Lane", line2: null, city: "Carlisle", state: "PA", postalCode: "17013", country: "US" } };
  await finalize({ ...c.g.gw, retrieveCheckoutSession: async (id) => ({ ...(await c.g.gw.retrieveCheckoutSession(id)), shipping }) }, c.sessionId);
  assert.doesNotMatch(JSON.stringify(await emails(c)), /Hidden Lane|Pat Example|Carlisle|17013/);
});
