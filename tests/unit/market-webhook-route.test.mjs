// The Stripe webhook route: marketplace events stop at the marketplace, and
// everything else reaches the code that always handled it.
import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { loadServer } from "./_market-load.mjs";

async function post(event, market) {
  const seen = [];
  const nothing = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? true : () => { seen.push(String(k)); }) });
  const handler = loadServer("src/pages/api/webhooks/stripe.ts", {
    "@/lib/stripe": { getStripe: () => ({ webhooks: { constructEvent: () => event } }) },
    "@/lib/market/webhook": { handleMarketEvent: async (e) => { seen.push("market:" + e.type); return market; } },
    "@/lib/book-cart-fulfillment": { finalizeBookCart: async () => void seen.push("finalizeBookCart"), expireBookCart: async () => void seen.push("expireBookCart") },
    "@/lib/db": { db: nothing }, "@/lib/email": nothing, "@/lib/template-engine": nothing, "@/lib/emails/membership": nothing, "@/lib/automation": nothing, "@/lib/trial-automation": nothing,
    "@/lib/contacts": nothing, "@/lib/book-orders": nothing, "@/lib/commission": nothing, "@/lib/analytics/track-outcome": nothing,
  }).default;
  const req = Object.assign(Readable.from([Buffer.from("{}")]), { method: "POST", headers: { "stripe-signature": "sig" } });
  const res = { setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, end() { return this; } };
  const saved = process.env.STRIPE_WEBHOOK_SECRET;
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  try { await handler(req, res); } finally { if (saved === undefined) delete process.env.STRIPE_WEBHOOK_SECRET; else process.env.STRIPE_WEBHOOK_SECRET = saved; }
  return { seen, code: res.code };
}
const event = (type, object) => ({ id: "evt_1", type, data: { object } });

test("book events still go to the book code", async () => {
  const done = await post(event("checkout.session.completed", { id: "cs_1", metadata: { bookCartCheckoutId: "b1" } }), null);
  assert.deepEqual([done.seen, done.code], [["market:checkout.session.completed", "finalizeBookCart"], 200]);
  const gone = await post(event("checkout.session.expired", { id: "cs_1", metadata: { bookCartCheckoutId: "b1" } }), null);
  assert.deepEqual([gone.seen, gone.code], [["market:checkout.session.expired", "expireBookCart"], 200]);
});

test("a marketplace event sends its own answer and goes no further", async () => {
  for (const status of [200, 409, 500]) {
    const r = await post(event("checkout.session.completed", { id: "cs_1", metadata: { marketOrderId: "o1", bookCartCheckoutId: "b1" } }), { status, body: {} });
    assert.deepEqual([r.seen, r.code], [["market:checkout.session.completed"], status]);
  }
});
