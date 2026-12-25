// When booking reminders are due and what they say, and deposits that can't be charged (SP-M4d). No database.
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer } from "./_market-load.mjs";

const core = loadServer("src/lib/market/booking-reminder-core.ts", {});
const slots = loadServer("src/lib/market/slots-core.ts", {});
const notice = loadServer("src/lib/market/booking-notice.ts", {});
const booking = loadServer("src/lib/market/booking-core.ts", {});
const gate = loadServer("src/lib/market/listing-gate.ts", {});
const form = loadServer("src/lib/market/listing-form.ts", {});
const NY = "America/New_York";
const due = (endAt, timezone = NY) => core.outcomeDueAt({ endAt: new Date(endAt), timezone }).toISOString();

test("the seller is asked at 9:00 on their own clock, the day after the booking ended", () => {
  assert.equal(due("2027-01-04T16:00:00Z"), "2027-01-05T14:00:00.000Z");
  assert.equal(due("2027-01-04T16:00:00Z", "America/Los_Angeles"), "2027-01-05T17:00:00.000Z");
  assert.equal(due("2027-01-05T03:00:00Z"), "2027-01-05T14:00:00.000Z", "10 PM on the 4th there, the 5th in UTC");
  assert.equal(due("2027-01-05T05:00:00Z"), "2027-01-05T14:00:00.000Z", "midnight belongs to the 4th");
  assert.equal(due("2027-01-05T05:00:00.001Z"), "2027-01-06T14:00:00.000Z");
  assert.equal(due("2027-12-31T20:00:00Z"), "2028-01-01T14:00:00.000Z");
});

test("9:00 stays 9:00 on the days the clocks change", () => {
  assert.equal(due("2027-03-13T20:00:00Z"), "2027-03-14T13:00:00.000Z", "spring: the next morning is already summer time");
  assert.equal(due("2027-03-14T20:00:00Z"), "2027-03-15T13:00:00.000Z");
  assert.equal(due("2027-11-06T20:00:00Z"), "2027-11-07T14:00:00.000Z", "fall: the next morning is winter time again");
  assert.equal(slots.clockTime(NY, "2027-03-14", 150).toISOString(), "2027-03-14T07:00:00.000Z", "2:30 doesn't exist, so it's the jump");
  assert.throws(() => slots.clockTime(NY, "nope", 0), RangeError);
});

test("a reminder is counted in real hours, and only while it's still true", () => {
  // 10:00 on the day after the clocks went forward: 24 hours before is 9:00 on the wall the day before.
  assert.equal(core.reminderUntil(new Date("2027-03-13T14:00:00Z"), 24).toISOString(), "2027-03-14T14:00:00.000Z");
  const now = new Date("2027-03-13T14:00:00Z"), later = new Date(now.getTime() + 1);
  const b = { status: "CONFIRMED", partStatus: "PAID", refundRunning: false, startAt: later };
  assert.equal(core.isStillTrue("UPCOMING", b, now), true);
  assert.equal(core.isStillTrue("UPCOMING", b, later), false, "it has started");
  assert.equal(core.isStillTrue("OUTCOME_NEEDED", b, later), true);
  for (const over of [{ status: "CANCELED_BY_BUYER" }, { status: "NO_SHOW" }, { partStatus: "REFUNDED" }, { refundRunning: true }]) {
    for (const event of ["UPCOMING", "OUTCOME_NEEDED"]) assert.equal(core.isStillTrue(event, { ...b, ...over }, now), false, event);
    assert.equal(core.isStillTrue("CANCELED_LATE", { ...b, ...over }, now), true, "that one has happened");
  }
});

test("the question to the seller only mentions a balance when there is one", () => {
  const facts = { title: "Boiler check", shop: "Heat Co", when: "Monday at 10", due: null, depositCents: 2500, balanceCents: 7500, balancePaidCents: 0, refundCents: 0, sellerPaysCardFee: true };
  assert.match(notice.bookingNotice("OUTCOME_NEEDED", "SELLER", facts).lines[1], /ask the buyer for the balance/);
  assert.doesNotMatch(notice.bookingNotice("OUTCOME_NEEDED", "SELLER", { ...facts, balanceCents: 0 }).lines[1], /balance/);
});

test("going live and booking refuse exactly the same deposits", () => {
  const NOW = new Date("2027-01-01T00:00:00Z");
  const seller = { id: "s", ownerUserId: "o", memberUserIds: [], status: "ACTIVE", isTest: false, stripeAccountId: "acct_1", stripeSimulated: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: [], agreementAcceptedVersion: 1, timezone: "UTC", credentials: [] };
  const viewer = { buyerId: null, buyerPayoutAccounts: [], production: false, simulated: true };
  let refused = 0;
  for (const priceCents of [0, 1, 49, 50, 51, 99, 100, 101, 197, 198, 4900, 4999, 5000, 10_000]) for (const depositBps of [0, 1, 50, 2500, 4999, 5000, 5100, 9900, 9999, 10_000]) {
    const p = booking.bookingProblem({ listing: { status: "APPROVED", type: "SERVICE", currency: "usd", priceCents }, states: ["PA"], depositBps, category: { active: true, requiresCredential: null, parent: null }, seller }, viewer, NOW);
    const deposit = Math.floor((priceCents * depositBps + 5000) / 10_000), left = priceCents - deposit;
    const bad = deposit < 50 || (left > 0 && left < 50);
    assert.equal(p !== null, bad, [priceCents, depositBps, p?.code].join());
    assert.equal(gate.depositMessage(priceCents, depositBps) !== null, bad, [priceCents, depositBps].join());
    refused += bad ? 1 : 0;
  }
  assert.ok(refused > 20);
});

test("the form warns while a deposit is typed, and says nothing until both numbers are there", () => {
  assert.equal(form.depositHint("40", "25"), null);
  assert.match(form.depositHint("40", "0"), /at least 50 cents/);
  assert.match(form.depositHint("40", "99"), /leaves \$0\.40/);
  assert.deepEqual([form.depositHint("", "0"), form.depositHint("40", ""), form.depositHint("abc", "0")], [null, null, null]);
});

test("the listing form shows the warning, for services only", () => {
  const { ListingForm } = loadServer("src/components/market/ListingForm.tsx", { "next/router": { useRouter: () => ({}) } });
  const show = (type) => renderToStaticMarkup(React.createElement(ListingForm, { sellerId: "s", categories: [], shipping: [], canEdit: true, onPreviewSite: false, initial: { ...form.emptyDraft(type), price: "40", service: { ...form.emptyService(), depositPercent: "0" } } }));
  assert.match(show("SERVICE"), /data-testid="deposit-warning">Set a deposit of at least 50 cents/);
  assert.doesNotMatch(show("GOODS_PHYSICAL"), /deposit/);
});
