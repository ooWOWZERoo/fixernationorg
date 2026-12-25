import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const { checkoutExpiresAt } = await loadTs("src/lib/market/gateway/checkout.ts");
const { createSimulatedGateway, SIM_KEY_PREFIX } = await loadTs("src/lib/market/gateway/simulated-core.ts");
const { idempotencyKeyFor } = await loadTs("src/lib/market/gateway/guards.ts");
const { createLiveGateway } = loadServer("src/lib/market/gateway/live.ts", { "@/lib/stripe": { getStripe() { throw new Error("no real Stripe in tests"); } } });

const NOW = new Date("2027-01-15T12:00:00.500Z");
const input = (over = {}) => ({
  lines: [
    { name: "Candle", unitAmountCents: 2500, quantity: 2, taxCode: "txcd_99999999", metadata: { marketLineId: "l1" } },
    { name: "Shipping from Shop", unitAmountCents: 1000, quantity: 1, metadata: { marketShippingFor: "so1" } },
  ],
  customerEmail: "buyer@example.test", successUrl: "https://x.test/done?s={CHECKOUT_SESSION_ID}", cancelUrl: "https://x.test/cart",
  expiresAt: checkoutExpiresAt(NOW, 30), transferGroup: "mkt_abc", metadata: { marketOrderId: "o1" },
  collectShippingAddress: true, automaticTax: false, discount: { couponId: "co_1", amountCents: 500 }, idempotencyKey: idempotencyKeyFor("checkout", "o1"), ...over,
});
const code = (c) => (e) => e.code === c;

test("a checkout ends a minute after the hold, within Stripe's 24 hours", () => {
  const start = Math.floor(NOW.getTime() / 1000);
  assert.equal(checkoutExpiresAt(NOW, 30) - start, 1860);
  assert.equal(checkoutExpiresAt(NOW, 1439) - start, 86_400);
  for (const bad of [29, 1440, 0, NaN]) assert.throws(() => checkoutExpiresAt(NOW, bad), RangeError);
});

function simulated() {
  const map = new Map();
  const audits = [];
  const clock = { ms: NOW.getTime() };
  const store = { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), list: async (p) => [...map].filter(([k]) => k.startsWith(p)).map(([, v]) => v) };
  const make = () => createSimulatedGateway(store, async (action, meta) => void audits.push([action, meta]), () => clock.ms);
  return { map, audits, clock, gw: make(), make };
}

test("simulated checkout: stored, repeatable, and its lines add up", async () => {
  const s = simulated();
  const made = await s.gw.createCheckoutSession(input());
  assert.match(made.id, /^cs_sim_[0-9a-f]{24}$/);
  assert.deepEqual(made, {
    id: made.id, paymentStatus: "unpaid", status: "open", amountTotalCents: 5500, paymentIntentId: null, latestChargeId: null, metadata: { marketOrderId: "o1" },
    url: "https://x.test/done?s=" + made.id, mode: "payment", currency: "usd", amountTaxCents: 0, amountDiscountCents: 500, shipping: null,
  });
  // Another server instance sees the same session, and a late retry returns it instead of failing on the end time.
  s.clock.ms += 5 * 60_000;
  assert.deepEqual(await s.make().createCheckoutSession(input()), made);
  assert.deepEqual(await s.make().retrieveCheckoutSession(made.id), made);
  const lines = await s.gw.listCheckoutLineItems(made.id);
  assert.deepEqual(lines.map((l) => [l.metadata, l.amountSubtotalCents, l.amountDiscountCents, l.amountTotalCents]), [[{ marketLineId: "l1" }, 5000, 417, 4583], [{ marketShippingFor: "so1" }, 1000, 83, 917]]);
  assert.equal(new Set(lines.map((l) => l.id)).size, 2);
  assert.deepEqual(s.audits.map(([a]) => a), ["market.simulated.checkout.created"]);
  assert.ok(!JSON.stringify(s.audits).includes("buyer@"));
});

test("simulated checkout: closing, running out of time, and Stripe's limits", async () => {
  const s = simulated();
  const { id } = await s.gw.createCheckoutSession(input());
  const close = (n) => s.gw.expireCheckoutSession({ sessionId: id, idempotencyKey: idempotencyKeyFor("expire", "p1", n) });
  const closed = await close(1);
  assert.deepEqual([closed.status, closed.url], ["expired", null]);
  assert.deepEqual(await close(1), closed);
  await assert.rejects(close(2), code("simulated_session_not_open"));

  const other = await s.gw.createCheckoutSession(input({ idempotencyKey: "mkt-checkout-o2" }));
  s.clock.ms += 31 * 60_000;
  assert.equal((await s.gw.retrieveCheckoutSession(other.id)).status, "expired");
  await assert.rejects(s.gw.expireCheckoutSession({ sessionId: other.id, idempotencyKey: "mkt-expire-p2" }), code("simulated_session_not_open"));
  await assert.rejects(s.gw.createCheckoutSession(input({ idempotencyKey: "mkt-checkout-o3" })), code("simulated_bad_expiry"));
  await assert.rejects(s.gw.listCheckoutLineItems("cs_test_real"), code("gateway_id_mismatch"));
});

test("simulated fees: pending is its own error, and settled fees come back", async () => {
  const s = simulated();
  const put = (v) => s.map.set(SIM_KEY_PREFIX + "pi_sim_a1", JSON.stringify({ paymentIntentId: "pi_sim_a1", chargeId: "ch_sim_a1", amountCents: 5500, ...v }));
  put({ feeCents: null, netCents: null });
  await assert.rejects(s.gw.retrievePaymentIntentFees("pi_sim_a1"), code("fees_pending"));
  put({ feeCents: 190, netCents: 5310 });
  assert.deepEqual(await s.gw.retrievePaymentIntentFees("pi_sim_a1"), { paymentIntentId: "pi_sim_a1", chargeId: "ch_sim_a1", feeCents: 190, netCents: 5310 });
});

test("both gateways refuse a checkout that can't be charged", async () => {
  const live = createLiveGateway({ checkout: { sessions: { create: async () => assert.fail("Stripe was called") } } });
  const [first] = input().lines;
  for (const gw of [simulated().gw, live]) {
    for (const over of [{ lines: [] }, { lines: Array(101).fill(first) }, { lines: [{ ...first, unitAmountCents: 1.5 }] }, { lines: [{ ...first, quantity: 0 }] }, { lines: [{ ...first, name: " " }] }, { discount: { couponId: "co_1", amountCents: 6000 } }]) {
      await assert.rejects(gw.createCheckoutSession(input(over)), code("checkout_input_invalid"), JSON.stringify(over));
    }
    await assert.rejects(gw.createCheckoutSession(input({ idempotencyKey: "o1" })), code("idempotency_key_invalid"));
  }
});

const SESSION = {
  id: "cs_test_1", payment_status: "paid", status: "complete", amount_total: 5940, payment_intent: { id: "pi_1", latest_charge: "ch_1" }, metadata: { marketOrderId: "o1" }, url: null, mode: "payment", currency: "usd",
  total_details: { amount_tax: 440, amount_discount: 500 }, shipping_details: { name: "Pat", address: { line1: "1 Main St", line2: null, city: "Troy", state: "NY", postal_code: "12180", country: "US" } },
};

test("live checkout sends what the spec asks for", async () => {
  const calls = [];
  const stripe = { checkout: { sessions: { create: async (...args) => { calls.push(args); return { ...SESSION, payment_status: "unpaid", status: "open", payment_intent: null, url: "https://checkout.stripe.test/1", shipping_details: null }; } } } };
  const made = await createLiveGateway(stripe).createCheckoutSession(input({ automaticTax: true }));
  assert.deepEqual([made.id, made.status, made.url, made.shipping], ["cs_test_1", "open", "https://checkout.stripe.test/1", null]);
  const [params, options] = calls[0];
  assert.deepEqual(options, { idempotencyKey: "mkt-checkout-o1" });
  assert.deepEqual(params, {
    mode: "payment", payment_method_types: ["card"], adaptive_pricing: { enabled: false },
    line_items: [
      { quantity: 2, price_data: { currency: "usd", unit_amount: 2500, tax_behavior: "exclusive", product_data: { name: "Candle", metadata: { marketLineId: "l1" }, tax_code: "txcd_99999999" } } },
      { quantity: 1, price_data: { currency: "usd", unit_amount: 1000, tax_behavior: "exclusive", product_data: { name: "Shipping from Shop", metadata: { marketShippingFor: "so1" } } } },
    ],
    success_url: "https://x.test/done?s={CHECKOUT_SESSION_ID}", cancel_url: "https://x.test/cart", expires_at: checkoutExpiresAt(NOW, 30), metadata: { marketOrderId: "o1" },
    payment_intent_data: { transfer_group: "mkt_abc" }, customer_email: "buyer@example.test", shipping_address_collection: { allowed_countries: ["US"] },
    automatic_tax: { enabled: true }, discounts: [{ coupon: "co_1" }],
  });
  await createLiveGateway(stripe).createCheckoutSession(input({ customerEmail: null, collectShippingAddress: false, discount: null }));
  for (const key of ["customer_email", "shipping_address_collection", "automatic_tax", "discounts"]) assert.equal(key in calls[1][0], false, key);
});

test("live checkout reads sessions and lines back, and refuses simulated ids", async () => {
  const item = { id: "li_1", description: "Candle", quantity: 2, amount_subtotal: 5000, amount_discount: 417, amount_tax: 367, amount_total: 4950, price: { product: { id: "prod_1", metadata: { marketLineId: "l1" } } } };
  let more = false;
  const seen = [];
  const gw = createLiveGateway({ checkout: { sessions: {
    retrieve: async () => SESSION,
    expire: async (...a) => { seen.push(a); return { ...SESSION, status: "expired" }; },
    listLineItems: async (...a) => { seen.push(a); return { data: [item, { ...item, id: "li_2", price: null }], has_more: more }; },
  } } });
  const s = await gw.retrieveCheckoutSession("cs_test_1");
  assert.deepEqual([s.paymentIntentId, s.latestChargeId, s.amountTaxCents, s.amountDiscountCents, s.mode, s.currency], ["pi_1", "ch_1", 440, 500, "payment", "usd"]);
  assert.deepEqual(s.shipping, { name: "Pat", address: { line1: "1 Main St", line2: null, city: "Troy", state: "NY", postalCode: "12180", country: "US" } });
  assert.equal((await gw.expireCheckoutSession({ sessionId: "cs_test_1", idempotencyKey: "mkt-expire-p1" })).status, "expired");
  assert.deepEqual(seen[0], ["cs_test_1", {}, { idempotencyKey: "mkt-expire-p1" }]);
  const lines = await gw.listCheckoutLineItems("cs_test_1");
  assert.deepEqual(lines[0], { id: "li_1", description: "Candle", quantity: 2, amountSubtotalCents: 5000, amountDiscountCents: 417, amountTaxCents: 367, amountTotalCents: 4950, metadata: { marketLineId: "l1" } });
  assert.deepEqual(lines[1].metadata, {});
  assert.deepEqual(seen[1], ["cs_test_1", { limit: 100, expand: ["data.price.product"] }]);
  more = true;
  await assert.rejects(gw.listCheckoutLineItems("cs_test_1"), code("checkout_lines_incomplete"));
  for (const run of [() => gw.listCheckoutLineItems("cs_sim_a1"), () => gw.expireCheckoutSession({ sessionId: "cs_sim_a1", idempotencyKey: "mkt-expire-p1" })]) await assert.rejects(run(), code("gateway_id_mismatch"));
});

test("live fees: pending only when there is a charge without a balance transaction", async () => {
  const fees = (latest_charge) => createLiveGateway({ paymentIntents: { retrieve: async () => ({ latest_charge }) } }).retrievePaymentIntentFees("pi_1");
  await assert.rejects(fees({ id: "ch_1", balance_transaction: null }), code("fees_pending"));
  await assert.rejects(fees(null), code("payment_not_charged"));
  assert.deepEqual(await fees({ id: "ch_1", balance_transaction: { fee: 190, net: 5310 } }), { paymentIntentId: "pi_1", chargeId: "ch_1", feeCents: 190, netCents: 5310 });
});

test("live balance transactions say which order, payment or transfer they belong to", async () => {
  let asked;
  const row = (id, source) => ({ id, type: "x", amount: 10, fee: 1, net: 9, source });
  const gw = createLiveGateway({ balanceTransactions: { list: async (params) => {
    asked = params;
    return { has_more: false, data: [
      row("txn_1", { id: "ch_1", object: "charge", transfer_group: "mkt_1", payment_intent: "pi_1" }), row("txn_2", { id: "trr_1", object: "transfer_reversal", transfer: "tr_1" }),
      row("txn_3", { id: "re_1", object: "refund", payment_intent: { id: "pi_2" }, charge: "ch_2" }), row("txn_4", "tr_9"), row("txn_5", null), row("txn_6", { id: "dp_1", object: "dispute", charge: { id: "ch_3" } }),
    ] };
  } } });
  const { data } = await gw.listBalanceTransactions({ createdFrom: 5, createdTo: 9, limit: 100 });
  assert.deepEqual([asked.expand, asked.created], [["data.source"], { gte: 5, lt: 9 }]);
  assert.deepEqual(data.map((t) => [t.sourceId, t.transferGroup, t.paymentIntentId, t.transferId, t.chargeId]), [
    ["ch_1", "mkt_1", "pi_1", null, null], ["trr_1", null, null, "tr_1", null], ["re_1", null, "pi_2", null, "ch_2"], ["tr_9", null, null, null, null], [null, null, null, null, null], ["dp_1", null, null, null, "ch_3"],
  ]);
});
