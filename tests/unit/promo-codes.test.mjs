// When a promo code can be used. Books, memberships and Fixer Market share the check.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const at = (ms) => new Date(Date.now() + ms);
const row = (over = {}) => ({ code: "SAVE", status: "ACTIVE", stripeCouponId: "co_1", affiliateId: "a1", discountType: "PERCENTAGE", discountValue: "10", validFrom: at(-1000), validUntil: null, maxUses: null, usedCount: 0, ...over });
const promoDb = (code) => ({ promoCode: { findUnique: async () => code } });
const INVALID = "This promo code is invalid or has expired.";

test("a code works from its start date until its end date, while it's on and has uses left", async () => {
  const usable = async (over) => (await loadServer("src/lib/promo-codes.ts", { "@/lib/db": { db: promoDb(row(over)) } }).validatePromoCode("SAVE")) !== null;
  for (const ok of [{}, { validUntil: at(60_000) }, { maxUses: 2, usedCount: 1 }]) assert.equal(await usable(ok), true, JSON.stringify(ok));
  for (const no of [{ validFrom: at(60_000) }, { validFrom: at(60_000), validUntil: at(120_000) }, { validUntil: at(-1) }, { status: "INACTIVE" }, { stripeCouponId: null }, { maxUses: 1, usedCount: 1 }]) assert.equal(await usable(no), false, JSON.stringify(no));
});

test("Fixer Market refuses a code that hasn't started", async () => {
  const load = (over) => loadServer("src/lib/market/quote.ts", { "@/lib/db": { db: promoDb(row(over)) } }).loadPromo("save");
  assert.equal((await load({})).code, "SAVE");
  await assert.rejects(load({ validFrom: at(60_000) }), (e) => e.code === "promo_invalid" && e.message === INVALID);
});

for (const [route, body] of [
  ["src/pages/api/checkout/create-book-session.ts", { priceId: "p1" }],
  ["src/pages/api/checkout/create-cart-session.ts", { items: [{ priceId: "p1", quantity: 1 }] }],
]) {
  test("book checkout refuses a code that hasn't started, and takes it once it has: " + route.split("/").pop(), async () => {
    const run = async (over) => {
      const sessions = [];
      const line = { productId: "b1", priceId: "p1", stripePriceId: "price_1", quantity: 1, unitAmount: 1000, currency: "usd" };
      const order = { create: async () => ({ id: "o1" }), update: async () => ({}) };
      const handler = loadServer(route, {
        "@/lib/db": { db: {
          ...promoDb(row(over)), bookOrder: order, bookCartCheckout: order,
          price: { findUnique: async () => ({ id: "p1", interval: "ONE_TIME", stripePriceId: "price_1", productId: "b1", product: { slug: "book", type: "BOOK" } }) },
          user: { findUnique: async () => ({ id: "u1", email: "a@example.test", stripeCustomerId: "cus_1" }) },
        } },
        "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: "u1" } }) },
        "@/lib/book-formats": { findFormatForPrice: async () => "PAPERBACK" }, "@/lib/site-origin": { siteOrigin: () => "https://site.test" },
        "@/lib/book-cart-server": { quoteBookCart: async () => ({ missing: [], currency: "usd", lines: [line] }), CartInputError: class extends Error {} },
        "@/lib/stripe": { isMissingStripeCustomer: () => false, getStripe: () => ({
          prices: { retrieve: async () => ({ active: true, type: "one_time", unit_amount: 1000, currency: "usd" }) },
          checkout: { sessions: { create: async (p) => { sessions.push(p); return { id: "cs_1", url: "https://pay.test" }; } } },
        }) },
      }).default;
      const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ method: "POST", headers: {}, body: { ...body, promoCode: "save" } }, res);
      return [res.statusCode, res.body.error ?? null, sessions.map((p) => p.discounts)];
    };
    assert.deepEqual(await run({ validFrom: at(60_000) }), [400, INVALID, []]);
    assert.deepEqual(await run({}), [200, null, [[{ coupon: "co_1" }]]]);
  });
}
