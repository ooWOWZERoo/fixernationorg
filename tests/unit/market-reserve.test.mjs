// Reserve arithmetic, the new seller's extra wait and the pause value (SP-M5a-2). Pure, no database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadTs } from "./_market-load.mjs";

const { inForce, lineNetAfterRefunds, newSellerExtraDays, reserveCovers, reserveFor, reserveLeft, reserveReleaseAt } = await loadTs("src/lib/market/reserve-core.ts");
const { payableNow } = await loadTs("src/lib/market/payout-core.ts");
const { payoutDelayDays } = await loadTs("src/lib/market/fulfilment-core.ts");
const flags = await loadTs("src/lib/market/flags-core.ts");

const POLICY = { bps: 1000, releaseDays: 90 };
const line = (over = {}, terms = {}) => ({
  id: "l", quantity: 1, grossCents: 5000, discountCents: 0, platformFeeCents: 750, fixedFeeShareCents: 0, processingFeeCents: 204, refundedCents: 0,
  termsSnapshot: { terms: { processingPaidBy: "SELLER", memberDiscountFundedBy: "PLATFORM", reserveBps: 1000, reserveReleaseDays: 90, holdDaysNewSeller: 7, ...terms } }, ...over,
});

test("each line is rounded down on its own", () => {
  // 5000 - 750 - 204 = 4046, and 10% of that is 404.6.
  assert.equal(reserveFor([line()], POLICY), 404);
  // Added up first it would be 809.2.
  assert.equal(reserveFor([line(), line()], POLICY), 808);
  assert.equal(reserveFor([line({ grossCents: 10, platformFeeCents: 1, processingFeeCents: 0 })], POLICY), 0);
  assert.equal(reserveFor([], POLICY), 0);
});

test("no rate or no time in the terms means no reserve", () => {
  for (const terms of [{ reserveBps: null }, { reserveBps: undefined }, { reserveReleaseDays: null }, { reserveReleaseDays: undefined }, { reserveBps: 0 }, { reserveReleaseDays: 0 }, { reserveBps: "1000" }, { reserveReleaseDays: -1 }]) {
    assert.equal(reserveFor([line({}, terms)], POLICY), 0, JSON.stringify(terms));
  }
  // Only the line that names one counts.
  assert.equal(reserveFor([line(), line({}, { reserveBps: null })], POLICY), 404);
});

test("terms that can't be read stop a reserve only while the policy is set", () => {
  for (const termsSnapshot of [null, undefined, "x", {}, { terms: null }]) {
    const lines = [line({ termsSnapshot })];
    for (const policy of [{ bps: null, releaseDays: null }, { bps: null, releaseDays: 90 }, { bps: 1000, releaseDays: null }]) assert.equal(reserveFor(lines, policy), 0);
    assert.throws(() => reserveFor(lines, POLICY), /can't be read/);
  }
});

test("an unset policy value switches the reserve off and is never filled in", () => {
  assert.equal(reserveFor([line()], { bps: null, releaseDays: 90 }), 0);
  assert.equal(reserveFor([line()], { bps: 1000, releaseDays: null }), 0);
  assert.equal(inForce(1000, null), null);
  assert.equal(inForce(null, 1000), null);
  // Both set: the policy's number is the one used.
  assert.equal(inForce(1000, 500), 500);
  assert.equal(reserveFor([line()], { bps: 500, releaseDays: 90 }), 202);
  assert.equal(inForce(1000, 0), 0);
  // Zero in the terms was agreed to, so the policy can't undo it.
  assert.equal(inForce(0, 1000), 0);
});

test("a refunded line only earns what's left, and never less than nothing", () => {
  assert.equal(lineNetAfterRefunds(line()), 4046);
  assert.equal(lineNetAfterRefunds(line({ refundedCents: 1000 })), 4046 - 1000 + 150);
  assert.equal(lineNetAfterRefunds(line({ refundedCents: 5000 })), 0);
  // Our discount: the buyer paid 4000 and we added 1000, which we stop paying as it's refunded.
  assert.equal(lineNetAfterRefunds(line({ discountCents: 1000, refundedCents: 2000 })), 4046 - 2000 - 500 + 375);
  assert.equal(lineNetAfterRefunds(line({ discountCents: 1000, refundedCents: 2000 }, { memberDiscountFundedBy: "SELLER" })), 3046 - 2000 + 375);
  assert.equal(lineNetAfterRefunds(line({ discountCents: 5000 })), 4046);
});

test("what's left, what it covers and what can be paid never go below zero", () => {
  const r = { heldCents: 404, consumedCents: 85, releasedCents: 0 };
  assert.equal(reserveLeft(r), 319);
  assert.equal(reserveCovers(100, r), 100);
  assert.equal(reserveCovers(5000, r), 319);
  assert.equal(reserveCovers(-5, r), 0);
  assert.equal(reserveCovers(100, null), 0);
  assert.equal(payableNow({ owedCents: 5046, inFlightCents: 0, heldBackCents: 404 }), 4642);
  assert.equal(payableNow({ owedCents: 100, inFlightCents: 50, heldBackCents: 404 }), 0);
});

test("the release date counts from payout eligibility", () => {
  assert.equal(reserveReleaseAt(new Date("2027-01-01T10:00:00Z"), 90).toISOString(), "2027-04-01T10:00:00.000Z");
});

test("the new seller's extra days count towards the approved 14 and only make it longer", () => {
  const rules = { payoutDelayDays: 7, newSellerDelayDays: 14, newSellerPeriodDays: 90 };
  const deliveredAt = new Date("2027-01-01");
  const wait = (newSellerExtraDays, over = {}) => payoutDelayDays({ deliveredAt, snapshot: null, tier: "NEW", activatedAt: deliveredAt, newSellerExtraDays, rules, ...over });
  assert.equal(wait(null), 14);
  assert.equal(wait(7), 14);
  assert.equal(wait(3), 14);
  assert.equal(wait(10), 17);
  assert.equal(wait(10, { tier: "TRUSTED" }), 7);
  assert.equal(wait(10, { activatedAt: new Date("2026-01-01") }), 7);
  const s = (d) => line({}, { holdDaysNewSeller: d }).termsSnapshot;
  assert.equal(newSellerExtraDays([s(7)], null), null);
  assert.equal(newSellerExtraDays([s(null)], 7), null);
  assert.equal(newSellerExtraDays([], 7), null);
  assert.equal(newSellerExtraDays([s(null), s(5)], 7), 7);
});

test("the pause is off by default, and anything unclear counts as paused", () => {
  assert.equal(flags.parseFlagRows([], {}).payoutsPaused, false);
  for (const [v, want] of [[null, false], [undefined, false], ["0", false], ["1", true], ["", true], ["true", true]]) assert.equal(flags.isPausedValue(v), want, String(v));
  // It has nothing to do with the marketplace switch, and the general switch route can't change it without a reason.
  assert.equal(flags.parseFlagRows([{ key: "market.payoutsPaused", value: "1" }], {}).enabled, false);
  for (const v of ["0", "1"]) assert.match(flags.refuseFlagChange("market.payoutsPaused", v, flags.parseFlagRows([], {}), {}), /Payouts page/);
});

test("the word escrow is nowhere in the site", () => {
  const src = new URL("../../src", import.meta.url).pathname;
  const hits = fs.readdirSync(src, { recursive: true }).filter((f) => /\.(ts|tsx)$/.test(f) && /escrow/i.test(fs.readFileSync(path.join(src, f), "utf8")));
  assert.deepEqual(hits, []);
});
