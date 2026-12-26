// Booking rules, deposit money and booking words (SP-M4b). No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const core = loadServer("src/lib/market/booking-core.ts", {});
const text = loadServer("src/lib/market/booking-text.ts", {});
const { depositCentsFor, earnedCents, collectedPart, collectedCents, bookingProblem } = core;

test("a deposit is rounded half up, and the balance makes up the price to the cent", () => {
  assert.deepEqual([depositCentsFor(9999, 2500), depositCentsFor(9998, 2500), depositCentsFor(1, 5000), depositCentsFor(101, 5000)], [2500, 2500, 1, 51]);
  assert.deepEqual([depositCentsFor(9999, 10_000), depositCentsFor(9999, 0)], [9999, 0]);
  for (const bad of [[1.5, 100], [-1, 100], [100, 10_001], [100, -1], [100, 0.5]]) assert.throws(() => depositCentsFor(...bad), RangeError);
});

test("fees and commission earned on the deposit and then the balance add up to one full payment", () => {
  for (const price of [51, 99, 101, 9999, 10_000, 12_345]) for (const bps of [1, 3333, 5000, 6667, 9999, 10_000]) for (const fee of [0, 1, 7, 1500]) {
    if (fee > price) continue;
    const deposit = depositCentsFor(price, bps);
    const first = earnedCents(fee, deposit, price);
    assert.ok(Number.isInteger(first) && first >= 0 && first <= fee && first <= deposit, [price, bps, fee].join());
    assert.equal(first + (earnedCents(fee, price, price) - first), fee);
    if (deposit === price) assert.equal(first, fee);
  }
  assert.equal(earnedCents(1500, 2500, 10_000), 375);
});

test("a booking's part shows what was paid, never the full price as if it had been", () => {
  const part = { id: "p", itemsCents: 10_000, platformFeeCents: 1500, fixedFeeCents: 30, lines: [{ id: "l", grossCents: 10_000, platformFeeCents: 1500, fixedFeeShareCents: 30 }] };
  const d = collectedPart(part, 2500);
  assert.deepEqual([d.id, d.itemsCents, d.platformFeeCents, d.fixedFeeCents, d.lines[0]], ["p", 2500, 375, d.lines[0].fixedFeeShareCents, { id: "l", grossCents: 2500, platformFeeCents: 375, fixedFeeShareCents: d.fixedFeeCents }]);
  assert.deepEqual(collectedPart(part, 10_000), part);
  for (const [p, n] of [[part, 0], [part, 10_001], [{ ...part, lines: [] }, 1], [{ ...part, lines: [...part.lines, ...part.lines] }, 1]]) assert.throws(() => collectedPart(p, n), (e) => e.code === "payment_mismatch");
  assert.equal(collectedCents([{ status: "PAID", amountCents: 5 }, { status: "EXPIRED", amountCents: 7 }, { status: "PAID", amountCents: 1 }]), 6);
});

const NOW = new Date("2027-01-10T12:00:00Z");
const license = (jurisdiction, over = {}) => ({ kind: "LICENSE", status: "VERIFIED", jurisdiction, expiresAt: new Date("2027-06-01"), verifiedAt: new Date("2026-06-01"), ...over });
const viewer = { buyerId: "buyer", buyerPayoutAccounts: [], production: false, simulated: true };
const ready = { id: "s", ownerUserId: "owner", memberUserIds: ["owner"], displayName: "Shop", status: "ACTIVE", tier: "STANDARD", isTest: false, timezone: "UTC", agreementAcceptedVersion: 1, stripeAccountId: "acct_1", stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: [], stripeSyncedAt: NOW, stripeSimulated: true, credentials: [] };
const problem = ({ listing, seller, category, depositBps = 2500, states = ["PA"] } = {}, v = {}, opts) =>
  bookingProblem({ listing: { status: "APPROVED", type: "SERVICE", currency: "usd", priceCents: 10_000, ...listing }, states, depositBps, category: { active: true, requiresCredential: null, parent: null, ...category }, seller: { ...ready, ...seller } }, { ...viewer, ...v }, NOW, opts);
const code = (...args) => problem(...args)?.code ?? null;

test("who can book what", () => {
  assert.equal(code(), null);
  assert.equal(code({}, { buyerId: null }), null, "a visitor can look");
  for (const c of [{ listing: { type: "GOODS_PHYSICAL" } }, { listing: { status: "DRAFT" } }, { listing: { currency: "eur" } }, { seller: { status: "SUSPENDED" } }, { category: { active: false } }, { category: { parent: { active: false, requiresCredential: null } } }]) assert.equal(code(c), "not_bookable", JSON.stringify(c));
  assert.equal(code({ seller: { isTest: true } }), null);
  assert.equal(code({ seller: { isTest: true } }, { production: true }), "not_bookable");
  for (const s of [{ agreementAcceptedVersion: null }, { stripeAccountId: null }, { stripeTransfersActive: false }, { stripeSimulated: false }]) assert.equal(code({ seller: s }), "seller_not_ready", JSON.stringify(s));
  assert.equal(code({}, { buyerId: "owner" }), "own_listing");
  assert.equal(code({}, { buyerPayoutAccounts: ["acct_1"] }), "own_listing");
  for (const depositBps of [0, null]) assert.equal(code({ depositBps }), "no_deposit");
  assert.equal(code({ listing: { priceCents: 199 } }), null, "50 cents");
  assert.equal(code({ listing: { priceCents: 197 } }), "deposit_too_small", "49 cents");
  assert.equal(code({ listing: { priceCents: 4000 }, depositBps: 9900 }), "balance_too_small", "40 cents would be left");
  assert.equal(code({ listing: { priceCents: 4900 }, depositBps: 9900 }), "balance_too_small", "49 cents");
  assert.equal(code({ listing: { priceCents: 5000 }, depositBps: 9900 }), null, "50 cents");
  assert.equal(code({ listing: { priceCents: 4000 }, depositBps: 10_000 }), null, "nothing left");
  assert.doesNotMatch(problem({ listing: { priceCents: 4000 }, depositBps: 9900 }).message, /escrow|—/i);
});

test("a license counts for a state the service is offered in, then for the state of the address", () => {
  const needs = { category: { requiresCredential: { kinds: ["LICENSE"] } } };
  assert.equal(code(needs), "credential_missing");
  const withLicense = (l, more) => ({ ...needs, seller: { credentials: [l] }, ...more });
  assert.equal(code(withLicense(license("PA"))), null);
  assert.equal(code(withLicense(license("OH"))), "credential_missing", "not where they work");
  assert.equal(code(withLicense(license("PA"), { states: ["OH", "PA"] })), null, "one of the two");
  assert.equal(code(withLicense(license("PA"), { states: ["OH", "PA"] }), {}, { state: "OH" }), "credential_missing", "the visit is in the other");
  assert.equal(code(withLicense(license("PA"), { states: ["OH", "PA"] }), {}, { state: "PA" }), null);
  assert.equal(code(withLicense(license("PA", { expiresAt: new Date("2027-01-09") }))), "credential_missing");
  assert.equal(code(withLicense(license("PA", { status: "REVOKED" }))), "credential_missing");
});

test("a listing with no readable place: only a category that needs a license turns the booking away", () => {
  const insured = { credentials: [license(null, { kind: "INSURANCE" })] };
  for (const states of [[], [null]]) {
    assert.equal(code({ states }), null, "nothing needed");
    assert.equal(code({ states, category: { requiresCredential: { kinds: ["INSURANCE"] } }, seller: insured }), null, "insurance has no state rule");
    assert.equal(code({ states, category: { requiresCredential: { kinds: ["INSURANCE"] } } }), "credential_missing");
    for (const category of [{ requiresCredential: { kinds: ["LICENSE"] } }, { parent: { active: true, requiresCredential: { kinds: ["LICENSE"] } } }]) {
      const c = { states, category, seller: { credentials: [license("PA")] } };
      assert.equal(code(c), "credential_missing", "a license can't match a place we can't name");
      assert.match(problem(c).message, /needs a state license.*hasn't listed a state/);
      assert.equal(code(c, {}, { state: "PA" }), null, "an address settles it");
    }
  }
});

test("booking times read on the seller's clock, and no text says escrow or uses an em dash", () => {
  assert.match(text.bookingWhen({ startAt: "2027-01-10T03:00:00Z", endAt: "2027-01-10T04:00:00Z", timezone: "America/Los_Angeles" }), /January 9|Jan 9/);
  for (const status of ["PENDING_PAYMENT", "CONFIRMED", "AWAITING_BALANCE", "COMPLETED", "EXPIRED", "CANCELED_BY_BUYER", "CANCELED_BY_SELLER", "NO_SHOW", "UNPAID_BALANCE", "REFUNDED"]) for (const late of [false, true]) for (const checking of [false, true]) {
    const t = text.bookingStatusText({ status, late, checking });
    assert.ok(t.text && t.tone, status);
    assert.doesNotMatch(t.text, /escrow|—|_/i);
  }
});
