import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { priceCart, sellerOwedCents } = await loadTs("src/lib/market/pricing.ts");
const money = await loadTs("src/lib/market/money.ts");

const TERMS = { takeRateBps: 1500, fixedFeeCents: null, minFeeCents: null, maxFeeCents: null };
const ship = (id, flatRateCents, freeOverCents = null) => ({ id, flatRateCents, freeOverCents });
const line = (lineId, unitPriceCents, over = {}) => ({ lineId, sellerId: "s1", quantity: 1, unitPriceCents, shippingProfile: null, ...over, terms: { ...TERMS, ...over.terms } });
const price = (...lines) => priceCart({ lines });
const sum = (rows, f) => rows.reduce((a, r) => a + r[f], 0);

// Repeatable random numbers, so a failure can be run again.
function random(seed) {
  let s = seed;
  return (max) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * max);
  };
}

test("the pricing file has no imports", () => {
  assert.doesNotMatch(fs.readFileSync(new URL("../../src/lib/market/pricing.ts", import.meta.url), "utf8"), /^\s*import\s|require\(/m);
});

test("the worked example: the seller is owed 5060", () => {
  const cart = price(line("l1", 5000, { shippingProfile: ship("p1", 1000) }));
  assert.equal(cart.ok, true);
  assert.equal(cart.lines[0].platformFeeCents, 750);
  assert.deepEqual([cart.subtotalCents, cart.shippingCents, cart.totalCents], [5000, 1000, 6000]);
  assert.equal(cart.totalCents - 500, 5500); // what the buyer pays
  const owed = (over = {}) => sellerOwedCents({ sellerNetBeforeProcessingCents: cart.subOrders[0].sellerNetBeforeProcessingCents, processingFeeCents: 190, processingPaidBy: "SELLER", discountCents: 500, discountFundedBy: "PLATFORM", ...over });
  assert.equal(owed(), 5060);
  assert.equal(owed({ processingPaidBy: "PLATFORM" }), 5250);
  assert.equal(owed({ discountFundedBy: "SELLER" }), 4560);
  // The platform keeps 750, funds the 500 discount and the 250 commission, and is left with nothing.
  assert.equal(cart.lines[0].platformFeeCents - 500 - 250, 0);
});

test("fees: half-up per line, then the minimum, the maximum and the line amount", () => {
  const fee = (cents, terms, quantity = 1) => price(line("l", cents, { quantity, terms })).lines[0].platformFeeCents;
  assert.equal(fee(3, {}), 0); // 0.45
  assert.equal(fee(10, {}), 2); // 1.5
  assert.equal(fee(333, {}, 3), 150); // 149.85 on the line, not three times 49.95
  assert.equal(fee(1000, { minFeeCents: 200 }), 200);
  assert.equal(fee(100000, { maxFeeCents: 900 }), 900);
  assert.equal(fee(1000, { minFeeCents: 500, maxFeeCents: 300 }), 300);
  assert.equal(fee(50, { minFeeCents: 200 }), 50);
});

test("the fixed fee is charged once per seller and split by largest remainder, whatever the order", () => {
  const terms = { fixedFeeCents: 100 };
  const lines = [line("c", 1000, { terms }), line("a", 1000, { terms }), line("b", 1000, { terms })];
  const shares = (ls) => Object.fromEntries(price(...ls).lines.map((l) => [l.lineId, l.fixedFeeShareCents]));
  assert.deepEqual(shares(lines), { a: 34, b: 33, c: 33 });
  assert.deepEqual(shares([...lines].reverse()), shares(lines));
  const cart = price(...lines, line("d", 1000, { sellerId: "s2", terms }));
  assert.deepEqual(cart.subOrders.map((s) => [s.sellerId, s.fixedFeeCents, s.platformFeeCents]), [["s1", 100, 450], ["s2", 100, 150]]);
  // Free goods with paid shipping still have to carry the fee somewhere.
  assert.deepEqual(shares([line("a", 0, { terms, shippingProfile: ship("p", 500) }), line("b", 0, { terms })]), { a: 50, b: 50 });
});

test("each shipping profile is charged once per seller", () => {
  const p1 = ship("p1", 500);
  const cart = price(line("a", 1000, { shippingProfile: p1 }), line("b", 1000, { shippingProfile: p1 }), line("c", 1000, { shippingProfile: ship("p2", 700) }), line("d", 1000, { sellerId: "s2", shippingProfile: ship("p3", 300) }), line("e", 1000));
  assert.deepEqual(cart.subOrders[0].shippingCharges, [{ profileId: "p1", cents: 500 }, { profileId: "p2", cents: 700 }]);
  assert.deepEqual(cart.subOrders.map((s) => s.shippingCents), [1200, 300]);
  assert.equal(cart.shippingCents, 1500);
  assert.throws(() => price(line("a", 1000, { shippingProfile: p1 }), line("b", 1000, { shippingProfile: ship("p1", 501) })), RangeError);
});

test("free shipping starts at the amount, and counts only that seller's goods", () => {
  const p = ship("p1", 500, 5000);
  const shipping = (...lines) => price(...lines).subOrders[0].shippingCents;
  assert.equal(shipping(line("a", 4999, { shippingProfile: p })), 500);
  assert.equal(shipping(line("a", 5000, { shippingProfile: p })), 0);
  assert.equal(shipping(line("a", 2500, { quantity: 2, shippingProfile: p })), 0);
  assert.equal(shipping(line("a", 4000, { shippingProfile: p }), line("b", 1000, { shippingProfile: ship("p2", 300) })), 300);
  assert.equal(shipping(line("a", 4000, { shippingProfile: p }), line("b", 9000, { sellerId: "s2" })), 500);
});

test("a cart is refused when the seller would lose money, terms disagree or it is too large", () => {
  const refusal = (...lines) => price(...lines).refusal;
  assert.deepEqual(refusal(line("a", 100, { terms: { fixedFeeCents: 86 } })), { code: "SELLER_NET_NEGATIVE", sellerId: "s1" });
  assert.equal(price(line("a", 100, { terms: { fixedFeeCents: 85 } })).subOrders[0].sellerNetBeforeProcessingCents, 0);
  assert.deepEqual(refusal(line("ok", 5000), line("a", 100, { sellerId: "s2", terms: { fixedFeeCents: 86 } })), { code: "SELLER_NET_NEGATIVE", sellerId: "s2" });
  assert.deepEqual(refusal(line("a", 1000, { terms: { fixedFeeCents: 30 } }), line("b", 1000)), { code: "FIXED_FEE_CONFLICT", sellerId: "s1" });
  assert.equal(price(line("a", 1000, { terms: { fixedFeeCents: 0 } }), line("b", 1000)).ok, true);
  assert.deepEqual(refusal(line("a", 60_000_000, { quantity: 2 })), { code: "AMOUNT_TOO_LARGE" });
  assert.deepEqual(refusal(line("a", 60_000_000), line("b", 60_000_000, { sellerId: "s2" })), { code: "AMOUNT_TOO_LARGE" });
});

test("malformed input throws", () => {
  for (const lines of [[], [line("a", 1), line("a", 1)], [line("a", 1.5)], [line("a", -1)], [line("a", 1, { quantity: 0 })], [line("a", 1, { terms: { takeRateBps: 10_001 } })], [line("a", 1, { terms: { fixedFeeCents: -1 } })]]) {
    assert.throws(() => priceCart({ lines }), RangeError);
  }
});

test("1,000 random carts: every cent is accounted for and money.ts agrees", () => {
  const r = random(20261225);
  let sold = 0;
  for (let n = 0; n < 1000; n++) {
    const fixed = [r(200), r(200), r(200)];
    const profiles = [0, 1, 2, 3].map((i) => ship("p" + i, r(1500), r(2) ? r(20000) : null));
    const lines = Array.from({ length: 1 + r(12) }, (_, i) => {
      const s = r(3);
      return line("l" + i, r(9000), {
        sellerId: "s" + s, quantity: 1 + r(5), shippingProfile: r(4) ? { ...profiles[r(4)] } : null,
        terms: { takeRateBps: r(3001), fixedFeeCents: fixed[s], minFeeCents: r(3) ? null : r(300), maxFeeCents: r(3) ? null : r(3000) },
      });
    });
    const cart = priceCart({ lines });
    if (!cart.ok) {
      assert.equal(cart.refusal.code, "SELLER_NET_NEGATIVE");
      continue;
    }
    sold++;
    assert.deepEqual(cart.lines.map((l) => l.lineId), lines.map((l) => l.lineId));
    for (const s of cart.subOrders) {
      const own = cart.lines.filter((l) => l.sellerId === s.sellerId);
      assert.equal(sum(own, "grossCents"), s.itemsCents);
      assert.equal(sum(own, "platformFeeCents"), s.platformFeeCents);
      assert.equal(sum(own, "fixedFeeShareCents"), s.fixedFeeCents);
      assert.equal(sum(s.shippingCharges, "cents"), s.shippingCents);
      assert.equal(s.sellerNetBeforeProcessingCents + s.platformFeeCents + s.fixedFeeCents, s.itemsCents + s.shippingCents);
      assert.ok(s.sellerNetBeforeProcessingCents >= 0);
      if (s.itemsCents > 0) assert.deepEqual(own.map((l) => l.fixedFeeShareCents), money.allocateLargestRemainder(s.fixedFeeCents, own.map((l) => l.grossCents), own.map((l) => l.lineId)));
    }
    cart.lines.forEach((l, i) => {
      const t = lines[i].terms;
      assert.equal(l.platformFeeCents, money.feeCents(l.grossCents, t.takeRateBps, { minCents: t.minFeeCents ?? undefined, maxCents: t.maxFeeCents ?? undefined }));
    });
    assert.equal(sum(cart.subOrders, "itemsCents") + sum(cart.subOrders, "shippingCents"), cart.totalCents);
    const shuffled = priceCart({ lines: [...lines].reverse() });
    assert.deepEqual([...shuffled.lines].reverse(), cart.lines);
  }
  assert.ok(sold > 700, "only " + sold + " carts were priced");
});
