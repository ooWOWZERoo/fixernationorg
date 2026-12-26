// Refund arithmetic (SP-M3d-1). No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/refund-core.ts");
const terms = (over = {}) => ({ terms: { processingPaidBy: "SELLER", memberDiscountFundedBy: "PLATFORM", ...over } });
const line = (id, over = {}) => ({ id, grossCents: 5000, discountCents: 417, taxCents: 0, platformFeeCents: 750, fixedFeeShareCents: 0, processingFeeCents: 190, commissionCents: 250, refundedCents: 0, termsSnapshot: terms(), ...over });
const part = (over = {}) => ({ id: "p1", sellerId: "s1", shippingCents: 1000, shippingDiscountCents: 83, shippingRefundedCents: 0, taxCents: 0, lines: [line("l1")], ...over });
const after = (parts, plan) => parts.map((p) => {
  const s = plan.parts.find((x) => x.subOrderId === p.id);
  return s ? { ...p, shippingRefundedCents: p.shippingRefundedCents + s.shippingCents, lines: p.lines.map((l) => ({ ...l, refundedCents: l.refundedCents + (s.lines.find((x) => x.lineId === l.id)?.cents ?? 0) })) } : p;
});
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);
const code = (c) => (e) => e.code === c;

test("the worked example in full", () => {
  const parts = [part()];
  const plan = core.planRefund(parts, core.everythingLeft(parts));
  const [s] = plan.parts;
  assert.deepEqual([plan.amountCents, s.sellerCents, s.feeCents, s.discountCents, s.lines[0].commissionCents, core.refundsAll(s)], [5500, 5250, 750, 500, 250, true]);
  assert.equal(core.cardFeeShare(s, parts[0].lines), 190);
  const entries = core.refundEntries("o1", "re_1", plan);
  assert.deepEqual(entries.map((e) => [e.account, e.amountCents]), [["REFUND_CLEARING", -5500], ["SELLER_PAYABLE", 5250], ["PLATFORM_REVENUE", 750], ["DISCOUNT_EXPENSE", -500]]);
  assert.equal(entries[0].stripeRef, "re_1");
  assert.deepEqual(core.waiverEntries("o1", [{ subOrderId: "p1", sellerId: "s1", cents: 190 }]).map((e) => [e.account, e.amountCents]), [["PROCESSING_EXPENSE", 190], ["SELLER_PAYABLE", -190]]);
  // What buyer protection had covered isn't paid to the seller again.
  assert.deepEqual(core.waiverEntries("o1", [{ subOrderId: "p1", sellerId: "s1", cents: 190, protectionCents: 90 }]).map((e) => [e.account, e.amountCents]), [["PROCESSING_EXPENSE", 190], ["PROTECTION_EXPENSE", -90], ["SELLER_PAYABLE", -100]]);
});

test("any run of partial refunds adds up to one full refund, and every journal balances", () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 150; round++) {
    const lines = Array.from({ length: 1 + rand(3) }, (_, i) => {
      const grossCents = 1 + rand(9000);
      return line("l" + i, {
        grossCents, discountCents: rand(grossCents + 1), taxCents: rand(700), platformFeeCents: rand(grossCents), fixedFeeShareCents: rand(60), processingFeeCents: rand(300), commissionCents: rand(200),
        termsSnapshot: terms({ processingPaidBy: rand(2) ? "SELLER" : "PLATFORM", memberDiscountFundedBy: rand(2) ? "SELLER" : "PLATFORM" }),
      });
    });
    const shippingCents = rand(1500);
    const start = [part({ shippingCents, shippingDiscountCents: rand(shippingCents + 1), taxCents: sum(lines, (l) => l.taxCents) + rand(90), lines })];
    const everything = core.everythingLeft(start);
    if (sum(everything.lines, (l) => l.cents) + sum(everything.shipping, (l) => l.cents) === 0) continue;
    const whole = core.planRefund(start, everything);
    const totals = { amount: 0, tax: 0, seller: 0, fee: 0, discount: 0, commission: 0, card: 0 };
    const add = (plan, now) => {
      assert.equal(sum(core.refundEntries("o1", "re_1", plan), (e) => e.amountCents), 0);
      for (const s of plan.parts) {
        totals.seller += s.sellerCents; totals.fee += s.feeCents; totals.discount += s.discountCents;
        totals.commission += sum(s.lines, (l) => l.commissionCents); totals.card += core.cardFeeShare(s, now[0].lines);
      }
      totals.amount += plan.amountCents; totals.tax += plan.taxCents;
    };
    let now = start;
    for (let i = 0; i < 3; i++) {
      const left = core.everythingLeft(now);
      const request = i === 2 ? left : { lines: left.lines.map((l) => ({ ...l, cents: rand(l.cents + 1) })), shipping: left.shipping.map((s) => ({ ...s, cents: rand(s.cents + 1) })) };
      const plan = core.planRefund(now, request);
      add(plan, now);
      now = after(now, plan);
    }
    const [w] = whole.parts;
    assert.deepEqual(totals, { amount: whole.amountCents, tax: whole.taxCents, seller: w.sellerCents, fee: w.feeCents, discount: w.discountCents, commission: sum(w.lines, (l) => l.commissionCents), card: core.cardFeeShare(w, lines) });
    // All the tax goes back, and so do our fee and the commission (R8).
    assert.equal(whole.taxCents, start[0].taxCents);
    assert.equal(w.feeCents, sum(lines, (l) => l.platformFeeCents + l.fixedFeeShareCents));
  }
});

test("tax follows what's refunded, for goods and shipping apart", () => {
  const parts = [part({ shippingDiscountCents: 0, taxCents: 360, lines: [line("l1", { discountCents: 0, taxCents: 300 })] })];
  const half = core.planRefund(parts, { lines: [{ lineId: "l1", cents: 2500 }], shipping: [] });
  assert.deepEqual([half.taxCents, half.amountCents], [150, 2650]);
  const ship = core.planRefund(parts, { lines: [], shipping: [{ subOrderId: "p1", cents: 1000 }] });
  assert.deepEqual([ship.taxCents, ship.amountCents, ship.parts[0].feeCents], [60, 1060, 0]);
});

test("a discount the seller paid for isn't given back to them", () => {
  const parts = [part({ lines: [line("l1", { termsSnapshot: terms({ memberDiscountFundedBy: "SELLER" }) })] })];
  const plan = core.planRefund(parts, core.everythingLeft(parts));
  assert.deepEqual([plan.parts[0].discountCents, plan.parts[0].sellerCents], [0, 5500 - 750]);
});

test("there's no card fee to waive when we pay it, and none is guessed while it isn't known", () => {
  const ours = [part({ lines: [line("l1", { termsSnapshot: terms({ processingPaidBy: "PLATFORM" }) })] })];
  assert.equal(core.cardFeeShare(core.planRefund(ours, core.everythingLeft(ours)).parts[0], ours[0].lines), 0);
  const unknown = [part({ lines: [line("l1", { processingFeeCents: null })] })];
  assert.equal(core.cardFeeShare(core.planRefund(unknown, core.everythingLeft(unknown)).parts[0], unknown[0].lines), null);
});

test("amounts that can't be right are refused", () => {
  const parts = [part({ lines: [line("l1", { refundedCents: 4000 })] })];
  const ask = (lines, shipping = []) => () => core.planRefund(parts, { lines, shipping });
  assert.throws(ask([{ lineId: "l1", cents: 584 }]), code("refund_too_much"));
  assert.throws(ask([], [{ subOrderId: "p1", cents: 918 }]), code("refund_too_much"));
  for (const cents of [-1, 1.5, Number.NaN]) assert.throws(ask([{ lineId: "l1", cents }]), code("refund_bad_amount"));
  assert.throws(ask([{ lineId: "other", cents: 1 }]), code("refund_unknown_item"));
  assert.throws(ask([{ lineId: "l1", cents: 1 }, { lineId: "l1", cents: 1 }]), code("refund_unknown_item"));
  assert.deepEqual(core.planRefund(parts, { lines: [], shipping: [] }), { amountCents: 0, taxCents: 0, shippingCents: 0, parts: [] });
});

test("no more is taken back than was refunded, is owed, or was sent", () => {
  const t = [{ id: "t2", leftCents: 100 }, { id: "t1", leftCents: 5060 }];
  assert.deepEqual(core.planReversals({ refundCents: 5250, debtCents: 5250, transfers: t }), [{ transferId: "t2", cents: 100 }, { transferId: "t1", cents: 5060 }]);
  assert.deepEqual(core.planReversals({ refundCents: 500, debtCents: 900, transfers: t }), [{ transferId: "t2", cents: 100 }, { transferId: "t1", cents: 400 }]);
  assert.deepEqual(core.planReversals({ refundCents: 500, debtCents: 50, transfers: t }), [{ transferId: "t2", cents: 50 }]);
  assert.deepEqual(core.planReversals({ refundCents: 500, debtCents: -10, transfers: t }), []);
});
