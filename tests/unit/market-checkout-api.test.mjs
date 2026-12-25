// Who gets through the cart and checkout handlers, before any order is made.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const ON = { "market.enabled": "1", "market.checkoutEnabled": "1" };

function load(route, { settings = ON, user = null, hits = 1, started = [], startError = null } = {}) {
  const db = {
    setting: { findMany: async () => Object.entries(settings).map(([key, value]) => ({ key, value })) },
    user: { findUnique: async () => ({ id: "u1", email: "buyer@example.test" }) },
    $queryRaw: async () => [{ count: hits }],
    $executeRaw: async () => 0,
  };
  return loadServer(route, {
    "@/lib/db": { db }, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => user && { user } },
    "@/lib/market/gateway": { getGateway: async () => ({ kind: "simulated" }) },
    "@/lib/market/checkout": { startMarketCheckout: async (input, deps) => { if (startError) throw startError(); started.push([input, deps]); return { url: "https://pay.test/x", orderId: "o1" }; } },
  }).default;
}

async function call(handler, req) {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  const real = console.error;
  console.error = () => {};
  try { await handler({ method: "POST", headers: {}, query: {}, socket: {}, ...req }, res); } finally { console.error = real; }
  return res;
}

const SESSION = "src/pages/api/market/checkout/session.ts";
const user = { id: "u1", email: "buyer@example.test" };
const body = { items: [{ variantId: "v1", quantity: 1 }], expectedTotalCents: 6000, termsDocumentId: "d1", termsBodyHash: "a".repeat(64), agreed: true };

test("checkout: a 404 while it's off, then sign-in, the limit and the terms box", async () => {
  for (const settings of [{}, { "market.enabled": "1" }, { "market.checkoutEnabled": "1" }]) {
    for (const route of [SESSION, "src/pages/api/market/cart/quote.ts"]) assert.equal((await call(load(route, { settings, user }), { body })).statusCode, 404);
  }
  assert.equal((await call(load(SESSION, { user }), { method: "GET" })).statusCode, 405);
  assert.equal((await call(load(SESSION), { body })).statusCode, 401);
  assert.equal((await call(load(SESSION, { user, hits: 21 }), { body })).statusCode, 429);
  const started = [];
  for (const bad of [{ ...body, agreed: false }, { ...body, agreed: undefined }, { ...body, items: [] }, { ...body, expectedTotalCents: undefined }, { ...body, expectedTotalCents: "6000" }, { ...body, expectedTotalCents: 60.5 }, { ...body, termsBodyHash: "x" }, { ...body, buyerId: "someone-else" }]) {
    assert.equal((await call(load(SESSION, { user, started }), { body: bad })).statusCode, 400, JSON.stringify(bad));
  }
  assert.equal(started.length, 0);
  const ok = await call(load(SESSION, { user, started }), { body });
  assert.deepEqual([ok.statusCode, ok.body, ok.headers["Cache-Control"]], [201, { url: "https://pay.test/x", orderId: "o1" }, "no-store"]);
  assert.deepEqual([started[0][0].buyer.id, started[0][0].expectedTotalCents, started[0][1].automaticTax], ["u1", 6000, false]);
});

test("buyers see messages written for them, and nothing else", async () => {
  const buyer = await call(load(SESSION, { user, startError: () => new Error("Stripe key sk_test_abc is wrong") }), { body });
  assert.equal(buyer.statusCode, 503);
  assert.ok(!JSON.stringify(buyer.body).includes("sk_"));
});

test("draft terms are refused on production and allowed on Preview", () => {
  const { buyerTermsUsable } = loadServer("src/lib/market/documents.ts", { "@/lib/db": { db: {} } });
  const draft = { title: "Terms", body: "DRAFT, not counsel reviewed.\n\nText." };
  const saved = process.env.VERCEL_ENV;
  try {
    process.env.VERCEL_ENV = "production";
    assert.deepEqual([buyerTermsUsable(draft), buyerTermsUsable({ title: "Terms", body: "Final text." }), buyerTermsUsable(null)], [false, true, false]);
    process.env.VERCEL_ENV = "preview";
    assert.equal(buyerTermsUsable(draft), true);
  } finally {
    if (saved === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved;
  }
});

test("releasing overdue stock is for admins, POST only, and leaves an audit row", async () => {
  const audits = [];
  const report = { checked: 2, released: 1, paid: 0, left: [{ orderId: "o2", reason: "stripe_unreachable" }], more: false };
  const handler = (actor) => loadServer("src/pages/api/admin/market/reservations/release.ts", {
    "@/lib/market/gateway": { getGateway: async () => ({}) },
    "@/lib/market/reservations": { releaseExpiredReservations: async () => report },
    "@/lib/market/admin-api": {
      requireMarketAdmin: async (_req, res) => { if (!actor) res.status(401).json({ error: "Unauthorized" }); return actor; },
      auditBy: () => ({}), auditAs: async (_req, by, action) => { audits.push([by.id, action]); },
    },
  }).default;
  assert.equal((await call(handler({ id: "a1" }), { method: "GET" })).statusCode, 405);
  assert.equal((await call(handler(null), {})).statusCode, 401);
  assert.equal(audits.length, 0);
  const ok = await call(handler({ id: "a1" }), {});
  assert.deepEqual([ok.statusCode, ok.body, audits], [200, report, [["a1", "market.reservations.swept"]]]);
});

test("production won't turn checkout on until final buyer terms are published", async () => {
  const run = async (terms, vercelEnv, key = "market.checkoutEnabled") => {
    const env = { isProduction: (e) => e.vercelEnv === "production", refuseFlagChange: () => null };
    let wrote = 0;
    const handler = loadServer("src/pages/api/admin/market/flags.ts", {
      "@/lib/db": { db: { $transaction: async () => { wrote += 1; return true; } } },
      "@/lib/analytics/admin-auth": { requireStaff: async () => ({ id: "a1", adminRole: "SUPER_ADMIN" }) },
      "@/lib/market/admin-api": { auditBy: () => ({}) }, "@/lib/market/audit-row": { marketAuditTx: async () => {} },
      "@/lib/market/documents": { latestBuyerTerms: async () => terms, buyerTermsUsable: (t) => Boolean(t && !t.draft) },
      "@/lib/market/flags": { FLAG_KEYS: ["market.enabled", "market.checkoutEnabled"], clearMarketFlagCache() {}, marketEnv: () => ({ vercelEnv }) },
      "@/lib/market/flags-core": env, "@/lib/market/overview": { loadMarketOverview: async () => ({ flags: {} }) },
    }).default;
    return [(await call(handler, { body: { key, value: "1" } })).statusCode, wrote];
  };
  assert.deepEqual(await run(null, "production"), [400, 0]);
  assert.deepEqual(await run({ draft: true }, "production"), [400, 0]);
  assert.deepEqual(await run({ draft: false }, "production"), [200, 1]);
  assert.deepEqual(await run({ draft: true }, "preview"), [200, 1]);
  assert.deepEqual(await run(null, "production", "market.enabled"), [200, 1]);
});
