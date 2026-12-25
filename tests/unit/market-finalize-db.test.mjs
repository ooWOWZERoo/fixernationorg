// Recording payments against a real, throwaway Postgres. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { connect, db, disconnect, gateway, lib, mails, order, promo, quiet, rnd, shop, skip, start, stubs, user, variant } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

let finalize, fees, webhook, sim, admin;
before(async () => {
  await connect();
  if (skip) return;
  finalize = loadServer("src/lib/market/finalize.ts", stubs).finalizeMarketPayment;
  fees = loadServer("src/lib/market/processing-fee.ts", stubs).settleProcessingFee;
  webhook = loadServer("src/lib/market/webhook.ts", stubs).handleMarketEvent;
  sim = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  admin = await db.user.create({ data: { email: "admin-" + rnd() + "@example.test", name: "Admin", adminRole: "ADMIN" } });
});
after(disconnect);

/** A saved checkout, not paid yet. */
async function open({ pairs, over, buyer: who } = {}) {
  const s = await shop();
  const buyer = who ?? (await user());
  const g = gateway();
  const items = pairs ?? [[await s.listing(), 1]];
  const { orderId } = await start(buyer, items, g.gw, over);
  const o = await order(orderId);
  return { s, buyer, g, orderId, variantId: items[0][0], sessionId: o.payments[0].stripeCheckoutSessionId, paymentId: o.payments[0].id, transferGroup: o.transferGroup };
}
const pay = (c, opts) => sim.paySimulatedSession(c.g.store, { sessionId: c.sessionId, transferGroup: c.transferGroup, ...opts });
/** What the sweep and the expired event do to an order. */
const end = (orderId, status = "EXPIRED") => db.$transaction([
  db.marketPayment.updateMany({ where: { orderId }, data: { status } }), db.marketOrder.update({ where: { id: orderId }, data: { status } }),
  db.marketSubOrder.updateMany({ where: { orderId }, data: { status: "CANCELED" } }),
]);
const event = (type, object, id = "evt_" + rnd()) => ({ id, type, data: { object } });
const sessionEvent = (c, type = "checkout.session.completed", id) => event(type, { id: c.sessionId, metadata: { marketOrderId: c.orderId } }, id);
const deliver = (c, e) => quiet(() => webhook(e, async () => c.g.gw));
const holds = (orderId) => db.marketPayoutHold.findMany({ where: { subOrder: { orderId } }, orderBy: { subOrderId: "asc" } });
const audits = (id, action) => db.auditLog.count({ where: { resourceId: id, action } });

/** Every journal on the order adds up to zero. Returns the account totals and the journal ids. */
async function ledger(orderId) {
  const rows = await db.marketLedgerEntry.findMany({ where: { orderId } });
  const [byJournal, byAccount] = [{}, {}];
  for (const r of rows) {
    byJournal[r.journalId] = (byJournal[r.journalId] ?? 0) + r.amountCents;
    byAccount[r.account] = (byAccount[r.account] ?? 0) + r.amountCents;
  }
  assert.ok(Object.values(byJournal).every((n) => n === 0), JSON.stringify(byJournal));
  return { ...byAccount, journals: Object.keys(byJournal).sort() };
}
/** A code whose affiliate earns `percent` on marketplace sales. */
async function earningPromo(percent, flat) {
  const code = await promo("FLAT", flat);
  const { affiliateId, affiliate } = await db.promoCode.findUniqueOrThrow({ where: { code }, include: { affiliate: true } });
  await db.commissionRule.create({ data: { affiliateId, name: "Market", type: "PERCENTAGE", rate: String(percent / 100), appliesTo: "MARKET" } });
  return { code, affiliateId, userId: affiliate.userId };
}
const uses = async (code) => (await db.promoCode.findUniqueOrThrow({ where: { code } })).usedCount;

test("the worked example: 50.00 with 10.00 shipping and 5.00 off leaves the seller 50.60", { skip }, async () => {
  const { code, affiliateId } = await earningPromo(5, "5");
  const c = await open({ over: { promoCode: code } });
  await pay(c);
  mails.length = 0;
  assert.equal((await finalize(c.g.gw, c.sessionId)).state, "paid");
  const o = await order(c.orderId);
  const [sub] = o.subOrders;
  assert.deepEqual([o.status, o.totalCents, o.discountCents, sub.status, sub.platformFeeCents, sub.processingFeeCents, sub.commissionCents, sub.sellerNetCents], ["PAID", 5500, 500, "PAID", 750, 190, 250, 5060]);
  assert.deepEqual([o.payments[0].status, o.payments[0].processingFeeCents, sub.lines[0].commissionCents, sub.lines[0].processingFeeCents], ["PAID", 190, 250, 190]);
  const { journals, ...totals } = await ledger(c.orderId);
  assert.deepEqual(totals, { PLATFORM_CASH: 5310, SELLER_PAYABLE: -5060, PLATFORM_REVENUE: -500, DISCOUNT_EXPENSE: 500, COMMISSION_PAYABLE: -250 });
  assert.deepEqual(journals, ["line:" + sub.lines[0].id + ":commission", "order:" + c.orderId + ":pay:" + c.paymentId, "order:" + c.orderId + ":processing:" + c.paymentId].sort());
  const v = await variant(c.variantId);
  assert.deepEqual([v.stockQty, v.reservedQty, await uses(code), await db.commissionLedger.count({ where: { affiliateId } })], [9, 0, 1, 1]);
  assert.deepEqual([o.reviewReason, (await holds(c.orderId)).length], [null, 0]);
  // One email each for the buyer and the seller.
  assert.deepEqual(mails.map((m) => m.to).sort(), [c.buyer.email, c.s.owner.email].sort());
});

test("the delivery address is saved, and stays out of audit rows and emails", { skip }, async () => {
  const c = await open();
  await pay(c);
  const shipping = { name: "Pat Example", address: { line1: "12 Hidden Lane", line2: null, city: "Carlisle", state: "PA", postal_code: "17013", country: "US" } };
  const gw = { ...c.g.gw, retrieveCheckoutSession: async (id) => ({ ...(await c.g.gw.retrieveCheckoutSession(id)), shipping }) };
  mails.length = 0;
  await finalize(gw, c.sessionId);
  const o = await order(c.orderId);
  assert.equal(JSON.stringify(o.shippingAddress).includes("12 Hidden Lane"), true);
  const said = JSON.stringify([mails, await db.auditLog.findMany({ where: { OR: [{ resourceId: c.orderId }, { resourceId: c.paymentId }] } }), await db.notification.findMany({ where: { userId: { in: [c.buyer.id, c.s.owner.id] } } })]);
  assert.equal(mails.length, 2);
  assert.doesNotMatch(said, /Hidden Lane|Pat Example|Carlisle|17013/);
});

test("the webhook, the buyer's page and the sweep at once: everything happens once", { skip }, async () => {
  for (let round = 0; round < 4; round++) {
    const { code, affiliateId } = await earningPromo(5, "5");
    const c = await open({ over: { promoCode: code } });
    await pay(c);
    await db.marketPayment.update({ where: { id: c.paymentId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    mails.length = 0;
    const id = "evt_" + rnd();
    const results = await Promise.all([
      deliver(c, sessionEvent(c, undefined, id)), deliver(c, sessionEvent(c, undefined, id)), deliver(c, sessionEvent(c)),
      finalize(c.g.gw, c.sessionId), finalize(c.g.gw, c.sessionId), finalize(c.g.gw, c.sessionId),
      quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => c.g.gw, limit: 500, variantIds: [c.variantId] })),
    ]);
    assert.ok(results.slice(0, 3).every((r) => r.status === 200 || r.status === 409), JSON.stringify(results.slice(0, 3)));
    const o = await order(c.orderId);
    const v = await variant(c.variantId);
    assert.deepEqual([o.status, o.subOrders[0].sellerNetCents, v.stockQty, v.reservedQty], ["PAID", 5060, 9, 0]);
    assert.deepEqual([await uses(code), await db.commissionLedger.count({ where: { affiliateId } }), await audits(c.orderId, "market.order.paid"), await audits(c.paymentId, "market.payment.fee_settled")], [1, 1, 1, 1]);
    assert.equal((await ledger(c.orderId)).journals.length, 3);
    assert.equal(mails.length, 2);
  }
});

test("the same event again answers 200 and changes nothing, and one still being handled answers 409", { skip }, async () => {
  const c = await open();
  await pay(c);
  const e = sessionEvent(c);
  assert.equal((await deliver(c, e)).status, 200);
  const before = [await ledger(c.orderId), await db.auditLog.count({ where: { resourceId: c.orderId } })];
  assert.equal((await deliver(c, e)).status, 200);
  assert.deepEqual([await ledger(c.orderId), await db.auditLog.count({ where: { resourceId: c.orderId } })], before);
  const busy = sessionEvent(c);
  await db.stripeEventLog.create({ data: { id: busy.id, type: busy.type } });
  assert.equal((await deliver(c, busy)).status, 409);
});

test("fee pending: the seller is owed the full amount until it's known, then it's taken once", { skip }, async () => {
  const c = await open();
  const { paymentIntentId, chargeId } = await pay(c, { feePending: true });
  await finalize(c.g.gw, c.sessionId);
  let o = await order(c.orderId);
  assert.deepEqual([o.status, o.payments[0].processingFeeCents, o.subOrders[0].processingFeeCents, o.subOrders[0].sellerNetCents], ["PAID", null, null, 5250]);
  assert.equal((await ledger(c.orderId)).journals.length, 1);
  assert.equal(await fees(c.g.gw, c.paymentId), "pending");
  // Stripe's own event can say so before the fee is there. That's fine too.
  const updated = () => event("charge.updated", { id: chargeId, payment_intent: paymentIntentId, transfer_group: c.transferGroup });
  assert.equal((await deliver(c, updated())).status, 200);
  await sim.reportSimulatedFee(c.g.store, paymentIntentId);
  const [reply, ...again] = await Promise.all([deliver(c, updated()), fees(c.g.gw, c.paymentId), fees(c.g.gw, c.paymentId)]);
  assert.equal(reply.status, 200);
  assert.ok(again.every((r) => r === "settled" || r === "already_settled"));
  o = await order(c.orderId);
  // 2.9% of 60.00 is 1.74, plus 30 cents.
  assert.deepEqual([o.payments[0].processingFeeCents, o.subOrders[0].processingFeeCents, o.subOrders[0].sellerNetCents], [204, 204, 5046]);
  const l = await ledger(c.orderId);
  assert.deepEqual([l.SELLER_PAYABLE, l.PLATFORM_CASH, l.journals.length], [-5046, 5796, 2]);
});

test("a charge event that beats the payment records it first", { skip }, async () => {
  const c = await open();
  const { paymentIntentId, chargeId } = await pay(c);
  assert.equal((await deliver(c, event("charge.updated", { id: chargeId, payment_intent: paymentIntentId, transfer_group: c.transferGroup }))).status, 200);
  const o = await order(c.orderId);
  assert.deepEqual([o.status, o.payments[0].processingFeeCents], ["PAID", 204]);
});

test("a late payment: recorded and held, with no stock taken, no commission and no word to the seller", { skip }, async () => {
  for (const status of ["EXPIRED", "CANCELED"]) {
    const { code, affiliateId } = await earningPromo(5, "5");
    const [a, b] = [await shop(), await shop()];
    const v = await a.listing();
    const c = await open({ pairs: [[v, 1], [await b.listing(), 1]], over: { promoCode: code } });
    await end(c.orderId, status);
    const stock = await variant(v);
    await pay(c, { evenIfEnded: true });
    mails.length = 0;
    const results = await quiet(() => Promise.all([finalize(c.g.gw, c.sessionId), finalize(c.g.gw, c.sessionId), deliver(c, sessionEvent(c))]));
    assert.equal(results.slice(0, 2).filter((r) => r.state === "late").length <= 1, true);
    const o = await order(c.orderId);
    assert.deepEqual([o.status, o.paidAt, o.payments[0].status, o.subOrders.map((s) => s.status)], [status, null, "PAID", ["CANCELED", "CANCELED"]]);
    assert.match(o.reviewReason, /paid after this checkout had ended/);
    const h = await holds(c.orderId);
    assert.deepEqual(h.map((x) => x.reason), ["SELLER_REVIEW", "SELLER_REVIEW"]);
    assert.equal(new Set(h.map((x) => x.sellerId)).size, 2);
    const now = await variant(v);
    assert.deepEqual([now.stockQty, now.reservedQty], [stock.stockQty, stock.reservedQty]);
    assert.equal(await db.commissionLedger.count({ where: { affiliateId } }), 0);
    const l = await ledger(c.orderId);
    assert.ok(l.PLATFORM_CASH > 0 && l.SELLER_PAYABLE < 0);
    assert.equal(l.COMMISSION_PAYABLE, undefined);
    assert.equal(mails.length, 0);
    assert.equal(await db.notification.count({ where: { userId: { in: [a.owner.id, b.owner.id] } } }), 0);
    assert.equal(await db.notification.count({ where: { userId: admin.id, link: "/admin/market/orders/" + c.orderId } }), 1);
  }
});

test("a dispute on a two-seller order holds both, once, even when it arrives before the payment", { skip }, async () => {
  const [a, b] = [await shop(), await shop()];
  const c = await open({ pairs: [[await a.listing(), 1], [await b.listing(), 1]] });
  const { chargeId, paymentIntentId } = await pay(c);
  // A dispute doesn't carry the transfer group, so the charge has to be looked up.
  const { id } = await sim.openSimulatedDispute(c.g.store, { chargeId, seed: rnd() });
  const dispute = { id, charge: chargeId, payment_intent: paymentIntentId, amount: 12000 };
  assert.equal((await deliver(c, event("charge.dispute.created", dispute))).status, 200);
  assert.equal((await deliver(c, event("charge.dispute.created", dispute))).status, 200);
  assert.equal((await order(c.orderId)).status, "PAID");
  const h = await holds(c.orderId);
  assert.deepEqual(h.map((x) => [x.reason, x.refId, x.releasedAt]), [["CHARGEBACK", dispute.id, null], ["CHARGEBACK", dispute.id, null]]);
  assert.deepEqual(h.map((x) => x.sellerId).sort(), [a.seller.id, b.seller.id].sort());
  const row = await db.marketChargeback.findUniqueOrThrow({ where: { stripeDisputeId: id } });
  assert.deepEqual([row.orderId, row.amountCents, row.withdrawnCents, await audits(row.id, "market.chargeback.opened")], [c.orderId, 12000, 12000, 1]);
  await ledger(c.orderId);
});

test("a refund made in Stripe is flagged and held, and nobody is charged for it", { skip }, async () => {
  const c = await open();
  const { chargeId, paymentIntentId } = await pay(c);
  const charge = { id: chargeId, payment_intent: paymentIntentId, transfer_group: c.transferGroup, amount_refunded: 1000 };
  assert.equal((await deliver(c, event("charge.refunded", charge))).status, 200);
  const o = await order(c.orderId);
  assert.match(o.reviewReason, /Stripe Dashboard, \$10\.00/);
  assert.deepEqual([o.status, o.subOrders[0].sellerNetCents, (await holds(c.orderId)).map((h) => h.reason)], ["PAID", 5046, ["SELLER_REVIEW"]]);
  assert.equal((await ledger(c.orderId)).journals.length, 2);
  assert.equal((await deliver(c, event("refund.failed", { id: "re_" + rnd(), charge: chargeId, payment_intent: paymentIntentId, amount: 1000 }))).status, 200);
  assert.equal((await order(c.orderId)).reviewReason.split("\n").length, 2);
});

test("an expired event gives the stock back, unless Stripe says it was paid or still open", { skip }, async () => {
  const c = await open();
  assert.equal((await deliver(c, sessionEvent(c, "checkout.session.expired"))).status, 500);
  assert.equal((await order(c.orderId)).status, "PENDING");
  await c.g.gw.expireCheckoutSession({ sessionId: c.sessionId, idempotencyKey: "mkt-expire-" + c.paymentId });
  assert.equal((await deliver(c, sessionEvent(c, "checkout.session.expired"))).status, 200);
  assert.deepEqual([(await order(c.orderId)).status, (await variant(c.variantId)).reservedQty], ["EXPIRED", 0]);
  const d = await open();
  await pay(d);
  assert.equal((await deliver(d, sessionEvent(d, "checkout.session.expired"))).status, 200);
  assert.equal((await order(d.orderId)).status, "PAID");
});

test("book, membership and unknown events aren't claimed, and Stripe isn't asked about them", { skip }, async () => {
  // With no payment waiting for its charge there's nothing a stray charge could belong to.
  const waiting = await db.marketPayment.findMany({ where: { stripeCheckoutSessionId: { not: null }, stripeChargeId: null }, select: { id: true, stripeCheckoutSessionId: true } });
  await db.marketPayment.updateMany({ where: { id: { in: waiting.map((w) => w.id) } }, data: { stripeCheckoutSessionId: null } });
  try {
    for (const e of [
      event("checkout.session.completed", { id: "cs_1", metadata: { bookCartCheckoutId: "b1" } }), event("checkout.session.expired", { id: "cs_1", metadata: { bookOrderId: "b1" } }),
      event("checkout.session.completed", { id: "cs_1", metadata: null }), event("customer.subscription.updated", { id: "sub_1" }), event("invoice.payment_failed", { id: "in_1" }),
      event("charge.updated", { id: "ch_1", payment_intent: "pi_1", transfer_group: null }), event("charge.refunded", { id: "ch_1", payment_intent: null, transfer_group: "group_1" }),
      event("refund.failed", { id: "re_1", charge: "ch_1", payment_intent: "pi_1" }),
    ]) {
      assert.equal(await webhook(e, async () => assert.fail("no need to ask Stripe")), null, e.type);
      assert.equal(await db.stripeEventLog.count({ where: { id: e.id } }), 0, e.type);
    }
  } finally {
    for (const w of waiting) await db.marketPayment.update({ where: { id: w.id }, data: { stripeCheckoutSessionId: w.stripeCheckoutSessionId } });
  }
  // Nothing else here handles disputes, so one about a book is looked up once and marked as dealt with.
  const asked = [];
  const gw = { retrieveCharge: async (id) => { asked.push(id); return { id, paymentIntentId: "pi_1", transferGroup: null }; } };
  for (const e of [event("charge.dispute.created", { id: "dp_1", charge: "ch_1", payment_intent: "pi_1" }), event("radar.early_fraud_warning.created", { id: "issfr_1", charge: "ch_1", payment_intent: "pi_1", fraud_type: "misc", actionable: true })]) {
    for (let i = 0; i < 2; i++) assert.equal((await webhook(e, async () => gw)).status, 200);
    assert.equal((await db.stripeEventLog.findUniqueOrThrow({ where: { id: e.id } })).status, "DONE");
  }
  assert.ok(asked.every((x) => x === "ch_1"));
  assert.equal(await db.marketChargeback.count({ where: { stripeDisputeId: "dp_1" } }) + await db.marketFraudWarning.count({ where: { id: "issfr_1" } }), 0);
});

test("one line whose commission is blocked and one that pays", { skip }, async () => {
  const { code, affiliateId, userId } = await earningPromo(5, "5");
  const [own, other] = [await shop(), await shop()];
  // The affiliate works for the first shop, so that line can't pay them.
  await db.sellerMember.create({ data: { sellerId: own.seller.id, userId, role: "STAFF" } });
  const c = await open({ pairs: [[await own.listing(), 1], [await other.listing({ priceCents: 2000 }), 1]], over: { promoCode: code } });
  await pay(c);
  await finalize(c.g.gw, c.sessionId);
  const o = await order(c.orderId);
  const [x, y] = [own, other].map((s) => o.subOrders.find((p) => p.sellerId === s.seller.id));
  assert.deepEqual([x.commissionCents, x.lines[0].commissionCents, x.lines[0].commissionBlockedReason !== null], [0, 0, true]);
  assert.deepEqual([y.commissionCents, y.lines[0].commissionCents, y.lines[0].commissionBlockedReason], [100, 100, null]);
  assert.equal(await db.commissionLedger.count({ where: { affiliateId } }), 1);
  // The buyer keeps the discount either way.
  assert.equal(o.discountCents, 500);
  assert.equal((await ledger(c.orderId)).COMMISSION_PAYABLE, -100);
});

test("a payment that doesn't match the order changes nothing, and the event is tried again", { skip }, async () => {
  const c = await open();
  await pay(c);
  const wrong = {
    "a price that moved": { listCheckoutLineItems: async (id) => (await c.g.gw.listCheckoutLineItems(id)).map((l, i) => (i ? l : { ...l, amountSubtotalCents: l.amountSubtotalCents - 1, amountTotalCents: l.amountTotalCents - 1 })) },
    "a second page of items": { listCheckoutLineItems: async () => { throw Object.assign(new Error("This checkout has more lines than expected."), { code: "checkout_lines_incomplete" }); } },
  };
  const change = (over) => ({ retrieveCheckoutSession: async (id) => { const s = await c.g.gw.retrieveCheckoutSession(id); return { ...s, ...over(s) }; } });
  Object.assign(wrong, {
    "another total": change((s) => ({ amountTotalCents: s.amountTotalCents + 1 })),
    "another buyer": change((s) => ({ metadata: { ...s.metadata, userId: "someone" } })),
    "another order": change((s) => ({ metadata: { ...s.metadata, marketOrderId: "other" } })),
    "another currency": change(() => ({ currency: "eur" })),
    "a subscription": change(() => ({ mode: "subscription" })),
    "no charge": change(() => ({ latestChargeId: null })),
    "the wrong Stripe mode": { kind: "live" },
  });
  for (const [name, over] of Object.entries(wrong)) await assert.rejects(finalize({ ...c.g.gw, ...over }, c.sessionId), undefined, name);
  const e = sessionEvent(c);
  assert.equal((await quiet(() => webhook(e, async () => ({ ...c.g.gw, ...wrong["another total"] })))).status, 500);
  assert.equal((await db.stripeEventLog.findUniqueOrThrow({ where: { id: e.id } })).status, "FAILED");
  const o = await order(c.orderId);
  assert.deepEqual([o.status, o.payments[0].status, (await variant(c.variantId)).reservedQty, (await ledger(c.orderId)).journals], ["PENDING", "OPEN", 1, []]);
  assert.equal((await deliver(c, e)).status, 200);
  assert.equal((await order(c.orderId)).status, "PAID");
});

test("not paid yet: nothing happens", { skip }, async () => {
  const c = await open();
  assert.equal((await finalize(c.g.gw, c.sessionId)).state, "not_paid");
  assert.equal((await order(c.orderId)).status, "PENDING");
});

test("a code at its limit still counts a buyer who already paid", { skip }, async () => {
  const { code } = await earningPromo(5, "5");
  const c = await open({ over: { promoCode: code } });
  await db.promoCode.update({ where: { code }, data: { maxUses: 1, usedCount: 1 } });
  await pay(c);
  await finalize(c.g.gw, c.sessionId);
  assert.deepEqual([(await order(c.orderId)).status, await uses(code)], ["PAID", 2]);
});

test("starting again after paying in another tab records that sale instead of taking a second payment", { skip }, async () => {
  const c = await open();
  await pay(c);
  await assert.rejects(start(c.buyer, [[c.variantId, 1]], c.g.gw), (e) => e.code === "earlier_order_paid" && e.status === 409);
  const o = await order(c.orderId);
  assert.deepEqual([o.status, await db.marketOrder.count({ where: { buyerId: c.buyer.id } }), (await variant(c.variantId)).stockQty], ["PAID", 1, 9]);
});

test("a sale paid at the last second is finished by the sweep", { skip }, async () => {
  const c = await open();
  await pay(c);
  await db.marketPayment.update({ where: { id: c.paymentId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const r = await quiet(() => lib.releaseExpiredReservations({ loadGateway: async () => c.g.gw, limit: 500, variantIds: [c.variantId] }));
  assert.deepEqual([r.paid, r.left, (await order(c.orderId)).status], [1, [], "PAID"]);
});
