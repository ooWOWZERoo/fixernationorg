import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const { normalizeMarketCartItems: norm, setMarketCartQuantity: setQty, parseStoredCart } = await loadTs("src/lib/market/cart-core.ts");
const core = await loadTs("src/lib/market/checkout-core.ts");
const { priceCart } = await loadTs("src/lib/market/pricing.ts");
const stock = await loadTs("src/lib/market/listing-stock.ts");

const item = (variantId, quantity) => ({ variantId, quantity });

test("the cart keeps ids and quantities only, and adds up repeats before checking limits", () => {
  assert.deepEqual(norm([{ variantId: "a", quantity: 2, priceCents: 1 }, item("b", 1), item("a", 3)]), [item("a", 5), item("b", 1)]);
  assert.deepEqual(norm([item("a", 20)]), [item("a", 20)]);
  assert.equal(norm([item("a", 11), item("a", 10)]), null);
  const lines = (n) => Array.from({ length: n }, (_, i) => item("v" + i, 1));
  assert.equal(norm(lines(20)).length, 20);
  assert.equal(norm(lines(21)), null);
  for (const bad of [null, {}, [null], ["a"], [item("", 1)], [item("a b", 1)], [item("a", 0)], [item("a", 1.5)], [item("a", "2")], [item("a", 21)], [item(5, 1)], Array(101).fill(item("a", 1))]) assert.equal(norm(bad), null, JSON.stringify(bad));
});

test("changing a quantity keeps the order, and saved junk is an empty cart", () => {
  const cart = [item("a", 1), item("b", 2)];
  assert.deepEqual(setQty(cart, "a", 4), [item("a", 4), item("b", 2)]);
  assert.deepEqual(setQty(cart, "a", 0), [item("b", 2)]);
  assert.deepEqual(setQty(cart, "c", 1), [...cart, item("c", 1)]);
  assert.equal(setQty(cart, "a", 21), null);
  for (const text of [null, "", "{", "{}", '[{"variantId":"a"}]']) assert.deepEqual(parseStoredCart(text), []);
  assert.deepEqual(parseStoredCart('[{"variantId":"a","quantity":2}]'), [item("a", 2)]);
});

const seller = (over = {}) => ({
  id: "s1", status: "ACTIVE", isTest: false, agreementAcceptedVersion: 1, ownerUserId: "owner", memberUserIds: ["staff"], stripeAccountId: "acct_1",
  stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: [], stripeSyncedAt: null, stripeSimulated: false, ...over,
});
const line = (over = {}) => ({
  quantity: 1, variant: { active: true, stockQty: 10, reservedQty: 0 }, listing: { status: "APPROVED", type: "GOODS_PHYSICAL", currency: "usd" },
  category: { active: true, parent: null }, shippingProfile: { sellerId: "s1" }, seller: seller(), ...over,
});
const viewer = (over = {}) => ({ buyerId: "buyer", buyerPayoutAccounts: [], production: false, simulated: false, ...over });
const code = (l, v) => core.lineProblem(line(l), viewer(v))?.code ?? null;

test("every reason a line can't be bought", () => {
  assert.equal(code(), null);
  const listing = (over) => ({ listing: { status: "APPROVED", type: "GOODS_PHYSICAL", currency: "usd", ...over } });
  const variant = (over) => ({ variant: { active: true, stockQty: 10, reservedQty: 0, ...over } });
  for (const [over, view, want] of [
    [listing({ status: "UNPUBLISHED" }), {}, "UNAVAILABLE"],
    [{ seller: seller({ status: "SUSPENDED" }) }, {}, "UNAVAILABLE"],
    [variant({ active: false }), {}, "UNAVAILABLE"],
    [{ category: { active: false, parent: null } }, {}, "UNAVAILABLE"],
    [{ category: { active: true, parent: { active: false } } }, {}, "UNAVAILABLE"],
    [{ seller: seller({ isTest: true }) }, { production: true }, "UNAVAILABLE"],
    [{ seller: seller({ isTest: true }) }, {}, null],
    [listing({ type: "SERVICE" }), {}, "SERVICE"],
    [listing({ type: "GOODS_DIGITAL" }), {}, "DIGITAL"],
    [listing({ currency: "cad" }), {}, "CURRENCY"],
    [{ seller: seller({ stripeTransfersActive: false }) }, {}, "SELLER_NOT_READY"],
    [{ seller: seller({ stripeAccountId: null }) }, {}, "SELLER_NOT_READY"],
    [{ seller: seller({ agreementAcceptedVersion: null }) }, {}, "SELLER_NOT_READY"],
    [{}, { simulated: true }, "SELLER_NOT_READY"],
    [{ seller: seller({ stripeSimulated: true }) }, {}, "SELLER_NOT_READY"],
    [{ seller: seller({ stripeSimulated: true }) }, { simulated: true }, null],
    [{ shippingProfile: null }, {}, "NO_SHIPPING"],
    [{ shippingProfile: { sellerId: "other" } }, {}, "NO_SHIPPING"],
    [{}, { buyerId: "owner" }, "OWN_LISTING"],
    [{}, { buyerId: "staff" }, "OWN_LISTING"],
    [{}, { buyerPayoutAccounts: ["acct_9", "acct_1"] }, "OWN_LISTING"],
    [{}, { buyerPayoutAccounts: ["acct_9"] }, null],
    [{}, { buyerId: null }, null],
    [variant({ stockQty: 5, reservedQty: 5 }), {}, "SOLD_OUT"],
    [{ ...variant({ stockQty: 5, reservedQty: 3 }), quantity: 3 }, {}, "NOT_ENOUGH"],
    [{ ...variant({ stockQty: 5, reservedQty: 3 }), quantity: 2 }, {}, null],
    [{ ...variant({ stockQty: null, reservedQty: 99 }), quantity: 20 }, {}, null],
  ]) assert.equal(code(over, view), want, JSON.stringify([over, view]));
  // An exact count is only given when it's low, as on the listing page.
  assert.match(core.lineProblem(line({ quantity: 9, variant: { active: true, stockQty: 3, reservedQty: 0 } }), viewer()).message, /Only 3 left/);
  assert.doesNotMatch(core.lineProblem(line({ quantity: 9, variant: { active: true, stockQty: 8, reservedQty: 0 } }), viewer()).message, /\d/);
});

test("an item that's gone shows nothing about itself", () => {
  const shown = core.publicLine({ variantId: "v1", quantity: 1, item: { title: "Secret", slug: "secret", sellerName: "Shop", unitPriceCents: 5 }, problem: core.UNAVAILABLE });
  assert.ok(!JSON.stringify(shown).toLowerCase().includes("secret"));
  assert.equal(shown.unitPriceCents, null);
});

const terms = { takeRateBps: 1500, fixedFeeCents: null, minFeeCents: null, maxFeeCents: null };
const free = { id: "p0", flatRateCents: 0, freeOverCents: null };
const paid = (id, flatRateCents) => ({ id, flatRateCents, freeOverCents: null });
const cart = (...lines) => priceCart({ lines: lines.map(([lineId, sellerId, unitPriceCents, shippingProfile]) => ({ lineId, sellerId, quantity: 1, unitPriceCents, terms, shippingProfile })) });

test("discount: 20% off an item with no shipping charge", () => {
  const d = core.discountCart(cart(["a", "s1", 5000, free]), core.parseDiscount("PERCENTAGE", "20.00"));
  assert.deepEqual(d, { discountCents: 1000, lineDiscountCents: [1000], shipping: [], totalCents: 4000 });
});

test("discount: spread over shipping too, to the cent, with two profiles for one seller", () => {
  const priced = cart(["a", "s1", 1999, paid("p1", 600)], ["b", "s1", 501, paid("p2", 333)], ["c", "s2", 777, free]);
  assert.equal(priced.shippingCents, 933);
  const d = core.discountCart(priced, { kind: "PERCENTAGE", hundredths: 1250 });
  assert.equal(d.discountCents, 526); // 12.5% of 4210 is 526.25
  assert.deepEqual(d.shipping.map((s) => [s.sellerId, s.profileId, s.cents]), [["s1", "p1", 600], ["s1", "p2", 333]]);
  assert.equal(d.lineDiscountCents.reduce((a, n) => a + n, 0) + d.shipping.reduce((a, s) => a + s.discountCents, 0), 526);
  assert.equal(d.totalCents, 4210 - 526);
  // A flat code never takes off more than the order.
  assert.deepEqual([core.discountCart(priced, { kind: "FLAT", hundredths: 999_999 }).totalCents, core.discountCart(priced, null).totalCents], [0, 4210]);
});

test("discount text and who pays for it", () => {
  assert.deepEqual(core.parseDiscount("PERCENTAGE", "12.5"), { kind: "PERCENTAGE", hundredths: 1250 });
  assert.deepEqual(core.parseDiscount("FLAT", "5"), { kind: "FLAT", hundredths: 500 });
  for (const [type, value] of [["PERCENTAGE", "100.01"], ["FLAT", "0"], ["FLAT", "-1"], ["FLAT", "1.005"], ["OTHER", "5"], ["FLAT", ""]]) assert.equal(core.parseDiscount(type, value), null, type + value);
  const l = (discountCents, fundedBy) => ({ discountCents, fundedBy });
  assert.equal(core.sellerFundedDiscountCents([l(100, "PLATFORM"), l(50, null)], 30), 0);
  assert.equal(core.sellerFundedDiscountCents([l(100, "SELLER"), l(50, "PLATFORM")], 30), 100);
  assert.equal(core.sellerFundedDiscountCents([l(100, "SELLER"), l(50, "SELLER")], 30), 180);
});

test("stock statements: one per option in id order, brackets round the check, stop at the first failure", async () => {
  const run = async (fn, lines, results = []) => {
    const calls = [];
    const out = await fn({ $executeRaw: async (q, ...v) => { calls.push({ sql: q.join("?").replace(/\s+/g, " "), v }); return results[calls.length - 1] ?? 1; } }, lines);
    return { out, calls };
  };
  const lines = [item("c", 1), item("a", 2), item("c", 3), item("b", 1)];
  const reserve = await run(stock.reserveVariantStock, lines);
  assert.equal(reserve.out, null);
  assert.deepEqual(reserve.calls.map((c) => c.v), [[2, "a", 2], [1, "b", 1], [4, "c", 4]]);
  for (const fn of [stock.reserveVariantStock, stock.consumeVariantStock]) for (const c of (await run(fn, lines)).calls) assert.match(c.sql, /WHERE "id" = \? AND .*\("stockQty" IS NULL OR [^)]+\)$/);
  const failed = await run(stock.reserveVariantStock, lines, [1, 0]);
  assert.deepEqual([failed.out, failed.calls.length], ["b", 2]);
  await assert.rejects(run(stock.releaseVariantStock, [item("a", 0)]), RangeError);
});
