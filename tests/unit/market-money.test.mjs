import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(fs.readFileSync(new URL("../../src/lib/market/money.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const { feeCents, subOrderFeeCents, allocateLargestRemainder, proportionKept, refundReversalDelta, clampInt, MAX_AMOUNT_CENTS } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

// Small deterministic PRNG so failures can be reproduced.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const randInt = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

test("fee rounds half up at the half-cent boundary", () => {
  assert.equal(feeCents(49, 100), 0);
  assert.equal(feeCents(50, 100), 1);
  assert.equal(feeCents(149, 100), 1);
  assert.equal(feeCents(150, 100), 2);
  assert.equal(feeCents(5000, 1500), 750);
  assert.equal(feeCents(1, 5000), 1);
  assert.equal(feeCents(0, 1500), 0);
  assert.equal(feeCents(MAX_AMOUNT_CENTS, 10000), MAX_AMOUNT_CENTS);
});

test("per-line min and max apply after rounding, fixed fee is added per sub-order", () => {
  assert.equal(feeCents(100, 100, { minCents: 30 }), 30);
  assert.equal(feeCents(100000, 1500, { maxCents: 500 }), 500);
  assert.equal(feeCents(100, 100, { minCents: 0, maxCents: 99 }), 1);
  assert.equal(feeCents(20, 1500, { minCents: 50 }), 20); // never more than the item sold for
  assert.equal(feeCents(0, 1500, { minCents: 50 }), 0);
  assert.equal(feeCents(1000, 1500, { minCents: 50, maxCents: 40 }), 40); // the maximum wins a conflict
  assert.equal(subOrderFeeCents([750, 30], 30), 810);
  assert.equal(subOrderFeeCents([], 0), 0);
});

test("fee rejects floats, negatives and out-of-range input", () => {
  assert.throws(() => feeCents(10.5, 100), RangeError);
  assert.throws(() => feeCents(-1, 100), RangeError);
  assert.throws(() => feeCents(100, 10001), RangeError);
  assert.throws(() => feeCents(100, 1.5), RangeError);
  assert.throws(() => feeCents(MAX_AMOUNT_CENTS + 1, 100), RangeError);
  assert.throws(() => feeCents(NaN, 100), RangeError);
});

test("clampInt truncates, clamps and refuses non-finite values", () => {
  assert.equal(clampInt(5.9, 0, 10), 5);
  assert.equal(clampInt(-3, 0, 10), 0);
  assert.equal(clampInt(99, 0, 10), 10);
  assert.throws(() => clampInt(NaN, 0, 10), RangeError);
  assert.throws(() => clampInt(Infinity, 0, 10), RangeError);
  assert.throws(() => clampInt(1, 5, 2), RangeError);
});

test("allocation always sums to the total (1,000 random cases)", () => {
  const r = rng(20261224);
  for (let i = 0; i < 1000; i++) {
    const total = randInt(r, 0, 1_000_000);
    const n = randInt(r, 1, 8);
    const weights = Array.from({ length: n }, () => randInt(r, 0, 5000));
    if (weights.every((w) => w === 0)) weights[0] = 1;
    const parts = allocateLargestRemainder(total, weights, weights.map((_, k) => "line" + k));
    assert.equal(parts.reduce((a, b) => a + b, 0), total, JSON.stringify({ total, weights }));
    const sumW = weights.reduce((a, b) => a + b, 0);
    parts.forEach((p, k) => {
      const exact = (total * weights[k]) / sumW;
      assert.ok(p >= Math.floor(exact) && p <= Math.ceil(exact), JSON.stringify({ total, weights, k, p }));
    });
  }
});

test("allocation handles large amounts exactly, negative totals, zero and ties", () => {
  const big = allocateLargestRemainder(MAX_AMOUNT_CENTS, [99_999_999, 99_999_998, 1]);
  assert.equal(big.reduce((a, b) => a + b, 0), MAX_AMOUNT_CENTS);
  assert.deepEqual(allocateLargestRemainder(-100, [1, 1, 1], ["a", "b", "c"]), [-34, -33, -33]);
  assert.deepEqual(allocateLargestRemainder(0, [0, 0]), [0, 0]);
  assert.deepEqual(allocateLargestRemainder(1, [1, 1], ["b", "a"]), [0, 1]);
  assert.deepEqual(allocateLargestRemainder(1, [1, 1]), [1, 0]);
  assert.deepEqual(allocateLargestRemainder(0, []), []);
  assert.throws(() => allocateLargestRemainder(5, [0, 0]), RangeError);
  assert.throws(() => allocateLargestRemainder(5, []), RangeError);
  assert.throws(() => allocateLargestRemainder(5, [-1, 2]), RangeError);
});

test("proportionKept floors exactly", () => {
  assert.equal(proportionKept(1000, 1, 3), 333);
  assert.equal(proportionKept(1000, 3, 3), 1000);
  assert.equal(proportionKept(1000, 0, 3), 0);
  assert.equal(proportionKept(MAX_AMOUNT_CENTS, MAX_AMOUNT_CENTS - 1, MAX_AMOUNT_CENTS), MAX_AMOUNT_CENTS - 1);
  assert.throws(() => proportionKept(100, 4, 3), RangeError);
  assert.throws(() => proportionKept(100, 1, 0), RangeError);
});

test("refund reversals add up exactly across partial refunds, and a full refund returns every cent", () => {
  const r = rng(77);
  for (let i = 0; i < 1000; i++) {
    const gross = randInt(r, 1, 500_000);
    const amount = randInt(r, 0, gross); // a fee, commission or tax amount within the line
    let refunded = 0;
    let reversed = 0;
    while (refunded < gross) {
      const next = Math.min(gross, refunded + randInt(r, 1, Math.max(1, Math.ceil(gross / 3))));
      const delta = refundReversalDelta(amount, gross, refunded, next);
      assert.ok(delta >= 0);
      reversed += delta;
      refunded = next;
    }
    assert.equal(reversed, amount, JSON.stringify({ gross, amount }));
  }
});

test("the same refunded total reverses the same amount however it was reached", () => {
  const amount = 1500, gross = 10001;
  const oneStep = refundReversalDelta(amount, gross, 0, 7777);
  const steps = refundReversalDelta(amount, gross, 0, 1234) + refundReversalDelta(amount, gross, 1234, 5000) + refundReversalDelta(amount, gross, 5000, 7777);
  assert.equal(oneStep, steps);
  assert.throws(() => refundReversalDelta(amount, gross, 500, 400), RangeError);
  assert.throws(() => refundReversalDelta(amount, gross, 0, gross + 1), RangeError);
});
