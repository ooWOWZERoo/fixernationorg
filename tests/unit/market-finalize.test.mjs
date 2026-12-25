// The money rules for a paid checkout, without a database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/finalize-core.ts");
const { simulatedFeeCents } = await loadTs("src/lib/market/gateway/simulated-pay.ts");

const line = (id, grossCents, over = {}, terms = {}) => ({
  id, quantity: 1, grossCents, discountCents: 0, platformFeeCents: Math.round(grossCents * 0.15), fixedFeeShareCents: 0,
  termsSnapshot: { terms: { processingPaidBy: "SELLER", memberDiscountFundedBy: "PLATFORM", ...terms } }, ...over,
});
const sub = (id, shippingCents, lines, over = {}) => ({
  id, sellerId: "s-" + id, itemsCents: lines.reduce((a, l) => a + l.grossCents, 0), shippingCents, shippingDiscountCents: 0,
  platformFeeCents: lines.reduce((a, l) => a + l.platformFeeCents, 0), fixedFeeCents: 0, lines, ...over,
});
const item = (metadata, amountSubtotalCents, { discount = 0, tax = 0, quantity = 1 } = {}) => ({
  id: "li", description: "x", quantity, metadata, amountSubtotalCents, amountDiscountCents: discount, amountTaxCents: tax, amountTotalCents: amountSubtotalCents - discount + tax,
});
const totals = (items) => ({
  amountTotalCents: items.reduce((a, i) => a + i.amountTotalCents, 0), amountTaxCents: items.reduce((a, i) => a + i.amountTaxCents, 0), amountDiscountCents: items.reduce((a, i) => a + i.amountDiscountCents, 0),
});
const sum = (entries) => entries.reduce((a, e) => a + e.amountCents, 0);
const on = (entries, account) => sum(entries.filter((e) => e.account === account));

const order = () => [sub("a", 1000, [line("l1", 5000)]), sub("b", 0, [line("l2", 1999), line("l3", 1)])];
const goodItems = () => [
  item({ marketLineId: "l1" }, 5000, { discount: 500, tax: 270 }), item({ marketShippingFor: "a" }, 600, { discount: 60 }), item({ marketShippingFor: "a" }, 400, { tax: 24 }),
  item({ marketLineId: "l2" }, 1999, { tax: 1 }), item({ marketLineId: "l3" }, 1),
];

test("Stripe's tax and discount are taken per line, and two shipping lines for one seller are added up", () => {
  const items = goodItems();
  const paid = core.matchPaidSession(order(), totals(items), items);
  assert.deepEqual([paid.totalCents, paid.taxCents, paid.discountCents], [7735, 295, 560]);
  assert.deepEqual(paid.lines.get("l1"), { discountCents: 500, taxCents: 270 });
  assert.deepEqual(paid.shipping.get("a"), { discountCents: 60, taxCents: 24 });
});

test("anything that differs from the order is refused", () => {
  const cases = {
    "a changed price": (i) => { i[0] = item({ marketLineId: "l1" }, 4999); },
    "a changed quantity": (i) => { i[0] = item({ marketLineId: "l1" }, 5000, { quantity: 2 }); },
    "a missing item": (i) => { i.splice(3, 1); },
    "missing shipping": (i) => { i.splice(1, 1); },
    "an item twice": (i) => { i.push(item({ marketLineId: "l3" }, 1)); },
    "someone else's item": (i) => { i.push(item({ marketLineId: "nope" }, 1)); },
    "a line with no id": (i) => { i.push(item({}, 1)); },
    "shipping for a seller who isn't in the order": (i) => { i.push(item({ marketShippingFor: "c" }, 1)); },
    "a line that doesn't add up": (i) => { i[0].amountTotalCents += 1; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const items = goodItems();
    change(items);
    assert.throws(() => core.matchPaidSession(order(), totals(items), items), (e) => e.code === "payment_mismatch", name);
  }
  const items = goodItems();
  for (const key of ["amountTotalCents", "amountTaxCents", "amountDiscountCents"]) {
    assert.throws(() => core.matchPaidSession(order(), { ...totals(items), [key]: totals(items)[key] + 1 }, items), (e) => e.code === "payment_mismatch", key);
  }
});

test("the journals add up to zero whoever pays for the discount and the processing", () => {
  for (const memberDiscountFundedBy of ["PLATFORM", "SELLER"]) {
    for (const processingPaidBy of ["SELLER", "PLATFORM"]) {
      const subs = order();
      for (const s of subs) for (const l of s.lines) l.termsSnapshot = { terms: { memberDiscountFundedBy, processingPaidBy } };
      const items = goodItems();
      const paid = core.matchPaidSession(subs, totals(items), items);
      const settled = core.applyStripeAmounts(subs, paid);
      const pay = core.paymentEntries("o", "ch", paid.totalCents, settled);
      assert.equal(sum(pay), 0);
      assert.ok(pay.every((e) => e.amountCents !== 0));
      assert.equal(on(pay, "DISCOUNT_EXPENSE"), memberDiscountFundedBy === "PLATFORM" ? 560 : 0);
      assert.equal(on(pay, "TAX_PAYABLE"), -295);
      const shares = core.splitProcessingFee(255, settled);
      assert.equal(shares.reduce((a, s) => a + s.cents, 0), 255);
      const fee = core.processingEntries("o", "ch", 255, shares);
      assert.equal(sum(fee), 0);
      assert.equal(on(fee, processingPaidBy === "SELLER" ? "SELLER_PAYABLE" : "PROCESSING_EXPENSE"), 255);
    }
  }
});

test("a fee split leaves tax out, and copes with a seller whose items were free", () => {
  const taxed = [sub("a", 0, [line("l1", 1000, { taxCents: 900 })]), sub("b", 0, [line("l2", 1000)])];
  assert.deepEqual(core.splitProcessingFee(100, taxed).map((s) => s.cents), [50, 50]);
  const free = [sub("a", 300, [line("l1", 500, { discountCents: 500 }), line("l2", 500, { discountCents: 500 })])];
  assert.deepEqual(core.splitProcessingFee(39, free).map((s) => s.cents), [20, 19]);
});

test("terms that can't be read stop everything", () => {
  assert.throws(() => core.lineTerms({ id: "l", termsSnapshot: null }), (e) => e.code === "terms_unreadable");
  assert.throws(() => core.splitProcessingFee(10, [sub("a", 0, [line("l1", 100, {}, { processingPaidBy: "NOBODY" })])]), (e) => e.code === "terms_unreadable");
});

test("the pretend card fee is 2.9% plus 30 cents, rounded half up", () => {
  assert.deepEqual([5500, 1, 100, 6000].map(simulatedFeeCents), [190, 30, 33, 204]);
});
