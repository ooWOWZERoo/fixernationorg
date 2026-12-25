// Seller fulfilment rules (SP-M3c): the status order, tracking details, automatic
// delivery, the payout wait and the handling chip. Pure, so it needs no database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/fulfilment-core.ts");
const { canMove, movesInto, checkShipment, carrierChoice, isAutoDeliverable, autoDeliveryCutoff, payoutEligibleAt, payoutDelayDays, snapshotPayoutDelay, completionBlock, handlingState, addressLines, canCorrectTracking, addDays } = core;

const DAY = 86_400_000;
const at = (iso) => new Date(iso);
const RULES = { payoutDelayDays: 7, newSellerDelayDays: 14, newSellerPeriodDays: 90 };

test("an order only moves forward, and paying can go straight to shipping", () => {
  assert.deepEqual([canMove("PAID", "ACCEPTED"), canMove("PAID", "SHIPPED"), canMove("ACCEPTED", "SHIPPED"), canMove("SHIPPED", "DELIVERED"), canMove("DELIVERED", "COMPLETED")], [true, true, true, true, true]);
  for (const [from, to] of [["ACCEPTED", "PAID"], ["SHIPPED", "ACCEPTED"], ["SHIPPED", "PAID"], ["DELIVERED", "SHIPPED"], ["COMPLETED", "DELIVERED"], ["PAID", "DELIVERED"], ["ACCEPTED", "DELIVERED"], ["SHIPPED", "COMPLETED"], ["PAID", "COMPLETED"], ["PENDING", "SHIPPED"], ["SHIPPED", "SHIPPED"]]) {
    assert.equal(canMove(from, to), false, from + " to " + to);
  }
  // A seller can cancel until it ships. A full refund can come at any time after paying, and nothing comes back from either.
  assert.deepEqual(movesInto("CANCELED").sort(), ["ACCEPTED", "PAID"]);
  assert.deepEqual(movesInto("REFUNDED").sort(), ["ACCEPTED", "COMPLETED", "DELIVERED", "PAID", "SHIPPED"]);
  for (const done of ["COMPLETED", "CANCELED", "REFUNDED"]) for (const to of ["PAID", "ACCEPTED", "SHIPPED", "DELIVERED", "COMPLETED"]) assert.equal(canMove(done, to), false);
  assert.deepEqual(movesInto("SHIPPED").sort(), ["ACCEPTED", "PAID"]);
  assert.deepEqual(movesInto("ACCEPTED"), ["PAID"]);
  assert.deepEqual(movesInto("PAID"), []);
});

test("tracking can be fixed while it's on its way, and not before or after", () => {
  assert.deepEqual(["PAID", "ACCEPTED", "SHIPPED", "DELIVERED", "COMPLETED"].map(canCorrectTracking), [false, false, true, false, false]);
});

test("a shipment needs a listed carrier and a tracking number of the right shape", () => {
  assert.deepEqual(checkShipment({ carrier: "UPS", trackingNumber: "1z 999 aa1 0123456784" }), { ok: true, carrier: "UPS", trackingNumber: "1Z999AA10123456784" });
  assert.deepEqual(checkShipment({ carrier: "USPS", otherCarrier: "ignored", trackingNumber: "9400-1112-0000-0000-0000-00" }), { ok: true, carrier: "USPS", trackingNumber: "9400-1112-0000-0000-0000-00" });
  assert.deepEqual(checkShipment({ carrier: "Other", otherCarrier: "  Pine   Tree Couriers ", trackingNumber: "PT12345" }), { ok: true, carrier: "Pine Tree Couriers", trackingNumber: "PT12345" });
  // A listed carrier typed under Other keeps one spelling.
  assert.equal(checkShipment({ carrier: "Other", otherCarrier: "fedex", trackingNumber: "12345678" }).carrier, "FedEx");
  const bad = (i) => assert.equal(checkShipment({ otherCarrier: null, ...i }).ok, false, JSON.stringify(i));
  bad({ carrier: "UPS", trackingNumber: "" });
  bad({ carrier: "UPS", trackingNumber: "   " });
  bad({ carrier: "UPS", trackingNumber: "1234" });
  bad({ carrier: "UPS", trackingNumber: "1".repeat(41) });
  bad({ carrier: "UPS", trackingNumber: "12345<script>" });
  bad({ carrier: "UPS", trackingNumber: "ABC 123 ###" });
  bad({ carrier: "Royal Mail", trackingNumber: "12345678" });
  bad({ carrier: "", trackingNumber: "12345678" });
  bad({ carrier: "Other", trackingNumber: "12345678" });
  bad({ carrier: "Other", otherCarrier: "  ", trackingNumber: "12345678" });
  bad({ carrier: "Other", otherCarrier: "other", trackingNumber: "12345678" });
  bad({ carrier: "Other", otherCarrier: "x", trackingNumber: "12345678" });
  bad({ carrier: "Other", otherCarrier: "<b>Hi</b>", trackingNumber: "12345678" });
  bad({ carrier: "Other", otherCarrier: "A".repeat(41), trackingNumber: "12345678" });
  assert.deepEqual(carrierChoice("UPS"), { carrier: "UPS", otherCarrier: "" });
  assert.deepEqual(carrierChoice("Pine Tree Couriers"), { carrier: "Other", otherCarrier: "Pine Tree Couriers" });
  assert.deepEqual(carrierChoice(null), { carrier: "Other", otherCarrier: "" });
});

test("automatic delivery waits the full time: day 13 isn't enough and day 14 is", () => {
  const now = at("2027-02-15T12:00:00.000Z");
  const shipped = (days, extraMs = 0) => new Date(now.getTime() - days * DAY - extraMs);
  assert.equal(isAutoDeliverable({ shippedAt: shipped(13), now, autoDeliveryDays: 14 }), false);
  assert.equal(isAutoDeliverable({ shippedAt: shipped(13, 23 * 3_600_000), now, autoDeliveryDays: 14 }), false);
  assert.equal(isAutoDeliverable({ shippedAt: shipped(14), now, autoDeliveryDays: 14 }), true);
  assert.equal(isAutoDeliverable({ shippedAt: shipped(14, -1), now, autoDeliveryDays: 14 }), false, "one millisecond short");
  assert.equal(isAutoDeliverable({ shippedAt: shipped(20), now, autoDeliveryDays: 14 }), true);
  // The setting decides, whatever any return window says.
  assert.equal(isAutoDeliverable({ shippedAt: shipped(10), now, autoDeliveryDays: 10 }), true);
  assert.equal(autoDeliveryCutoff(now, 14).getTime(), now.getTime() - 14 * DAY);
});

test("the payout wait: 7 days for most, 14 in all for a new seller, and a promoted seller waits 7", () => {
  const deliveredAt = at("2027-03-01T10:00:00.000Z");
  const ago = (days) => new Date(deliveredAt.getTime() - days * DAY);
  const when = (over) => payoutEligibleAt({ deliveredAt, snapshot: null, tier: "TRUSTED", activatedAt: ago(400), rules: RULES, ...over });
  assert.equal(when({}).getTime(), addDays(deliveredAt, 7).getTime());
  // NEW and under 90 days old: 14 in total, not 7 + 14.
  assert.equal(when({ tier: "NEW", activatedAt: ago(10) }).getTime(), addDays(deliveredAt, 14).getTime());
  assert.equal(when({ tier: "NEW", activatedAt: ago(89) }).getTime(), addDays(deliveredAt, 14).getTime());
  assert.equal(payoutDelayDays({ deliveredAt, snapshot: null, tier: "NEW", activatedAt: ago(10), rules: RULES }), 14);
  // NEW at 90 days or older, and a promoted seller, wait the ordinary 7.
  assert.equal(when({ tier: "NEW", activatedAt: ago(90) }).getTime(), addDays(deliveredAt, 7).getTime());
  assert.equal(when({ tier: "NEW", activatedAt: ago(91) }).getTime(), addDays(deliveredAt, 7).getTime());
  for (const tier of ["TRUSTED", "TOP"]) {
    assert.equal(when({ tier, activatedAt: ago(5) }).getTime(), addDays(deliveredAt, 7).getTime(), "promoted early: " + tier);
    assert.equal(when({ tier, activatedAt: ago(200) }).getTime(), addDays(deliveredAt, 7).getTime());
  }
  // No start date: it can't be shown that the seller is past the new period.
  assert.equal(when({ tier: "NEW", activatedAt: null }).getTime(), addDays(deliveredAt, 14).getTime());
  assert.equal(when({ tier: "TOP", activatedAt: null }).getTime(), addDays(deliveredAt, 7).getTime());
});

test("the order's own wait wins over the setting, and a new seller still gets the longer of the two", () => {
  const deliveredAt = at("2027-03-01T10:00:00.000Z");
  const base = { deliveredAt, tier: "TRUSTED", activatedAt: new Date(deliveredAt.getTime() - 300 * DAY), rules: RULES };
  assert.equal(payoutDelayDays({ ...base, snapshot: 3 }), 3);
  assert.equal(payoutDelayDays({ ...base, snapshot: 0 }), 0);
  assert.equal(payoutDelayDays({ ...base, snapshot: 30 }), 30);
  assert.equal(payoutDelayDays({ ...base, snapshot: 3, tier: "NEW", activatedAt: deliveredAt }), 14);
  assert.equal(payoutDelayDays({ ...base, snapshot: 30, tier: "NEW", activatedAt: deliveredAt }), 30);
  // A period of 0 days means nobody counts as new.
  assert.equal(payoutDelayDays({ ...base, tier: "NEW", activatedAt: deliveredAt, snapshot: null, rules: { ...RULES, newSellerPeriodDays: 0 } }), 7);
});

test("reading the wait an order was sold under", () => {
  const line = (days) => ({ terms: { takeRateBps: 1500, payoutDelayDays: days }, sources: [], agreementVersion: 1 });
  assert.equal(snapshotPayoutDelay([line(null), line(null)], 7), null);
  assert.equal(snapshotPayoutDelay([line(3)], 7), 3);
  assert.equal(snapshotPayoutDelay([line(3), line(10)], 7), 10);
  // A line with no wait of its own uses the setting, and the part waits for the longest.
  assert.equal(snapshotPayoutDelay([line(3), line(null)], 7), 7);
  assert.equal(snapshotPayoutDelay([line(0)], 7), 0);
  assert.equal(snapshotPayoutDelay([null, "x", {}, { terms: null }, { terms: { payoutDelayDays: "5" } }, { terms: { payoutDelayDays: -1 } }, { terms: { payoutDelayDays: 2.5 } }], 7), null);
  assert.equal(snapshotPayoutDelay([], 7), null);
});

test("a delivered part completes only after its wait, with no hold", () => {
  const now = at("2027-03-10T00:00:00.000Z");
  const ok = { status: "DELIVERED", payoutEligibleAt: at("2027-03-09T00:00:00.000Z"), now, activeHolds: 0 };
  assert.equal(completionBlock(ok), null);
  assert.equal(completionBlock({ ...ok, payoutEligibleAt: now }), null, "eligible at this very moment");
  assert.equal(completionBlock({ ...ok, payoutEligibleAt: at("2027-03-10T00:00:00.001Z") }), "not_yet");
  assert.equal(completionBlock({ ...ok, payoutEligibleAt: null }), "not_yet");
  assert.equal(completionBlock({ ...ok, activeHolds: 1 }), "held");
  for (const status of ["PAID", "ACCEPTED", "SHIPPED", "COMPLETED", "CANCELED"]) assert.equal(completionBlock({ ...ok, status }), "wrong_status");
});

test("the handling chip warns and never cancels", () => {
  const paidAt = at("2027-03-01T00:00:00.000Z");
  const at_ = (hours, over = {}) => handlingState({ status: "PAID", paidAt, handlingDays: 3, now: new Date(paidAt.getTime() + hours * 3_600_000), ...over });
  assert.equal(at_(0), "ok");
  assert.equal(at_(47), "ok");
  assert.equal(at_(48), "due_soon");
  assert.equal(at_(72), "due_soon", "due this very moment");
  assert.equal(at_(72.01), "late");
  assert.equal(at_(24 * 40), "late");
  assert.equal(at_(24 * 40, { status: "ACCEPTED" }), "late");
  for (const status of ["SHIPPED", "DELIVERED", "COMPLETED", "PENDING"]) assert.equal(at_(24 * 40, { status }), "none");
  assert.equal(at_(24 * 40, { handlingDays: null }), "none");
  assert.equal(at_(24 * 40, { paidAt: null }), "none");
});

test("the delivery address prints only text, in order", () => {
  assert.deepEqual(addressLines({ name: "Sam Buyer", address: { line1: "1 Main St", line2: "Apt 2", city: "Harrisburg", state: "PA", postalCode: "17013", country: "US" } }), ["Sam Buyer", "1 Main St", "Apt 2", "Harrisburg, PA 17013", "US"]);
  assert.deepEqual(addressLines({ name: null, address: { line1: "1 Main St", line2: null, city: "Harrisburg", state: null, postalCode: null, country: "US" } }), ["1 Main St", "Harrisburg", "US"]);
  for (const nothing of [null, undefined, "x", 5, [], {}, { address: 3 }, { name: 4, address: { line1: {} } }]) assert.deepEqual(addressLines(nothing), []);
});

test("the migration needs both a carrier and a tracking number for a shipped part", () => {
  const sql = fs.readFileSync(new URL("../../prisma/migrations/20270101_market_m3c_fulfilment/migration.sql", import.meta.url), "utf8");
  // Each column is tested for NULL itself, because a CHECK lets a NULL result through.
  assert.match(sql, /"shippedAt" IS NULL OR \(\s*"carrier" IS NOT NULL AND length\(btrim\("carrier"\)\) > 0\s*AND "trackingNumber" IS NOT NULL AND length\(btrim\("trackingNumber"\)\) > 0/);
  assert.match(sql, /CHECK \("status" <> 'SHIPPED' OR "shippedAt" IS NOT NULL\)/);
  assert.doesNotMatch(sql, /DROP|DELETE|ALTER COLUMN|ADD COLUMN/i);
});
