// A seller's own return terms: what they can enter, what is saved with an order, what a case follows, and the words. No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const R = await loadTs("src/lib/market/return-terms.ts");
const C = await loadTs("src/lib/market/case-core.ts");
const { listingSchema, returnColumns } = await loadTs("src/lib/market/listing-input.ts");
const { goLiveProblems } = await loadTs("src/lib/market/listing-gate.ts");
const form = await loadTs("src/lib/market/listing-form.ts");
const snap = await loadTs("src/lib/market/terms-snapshot.ts");
const store = await loadTs("src/lib/market/storefront-core.ts");

const YES = { accepted: true, windowDays: 14, shippingPaidBy: "BUYER", restockingFeeBps: 1000, note: null };
const NO = { accepted: false, note: null };
const DAY = 86_400_000;
const T0 = new Date("2026-03-01T10:00:00.000Z");
const at = (days, ms = 0) => new Date(T0.getTime() + days * DAY + ms);
const POLICY = { sellerResponseHours: 48, returns: { windowDays: 30, shippingPayer: "seller_when_faulty", restockingFeeBps: 0 }, protection: { windowDays: 90, claimCap: "line_amount_paid" }, autoDeliveryDays: 14 };
const facts = (returnTerms, over = {}) => ({ type: "GOODS_PHYSICAL", partStatus: "DELIVERED", paidAt: T0, handlingDays: 2, deliveredAt: at(5), serviceEndedAt: null, leftCents: 5000, chargebackOpen: false, caseOpen: false, returnTerms, ...over });
const check = (kind, f, now, p = POLICY) => C.checkOpen(kind, f, p, now);
const codeOf = (r) => (r.ok ? "ok" : r.code);

test("a return follows the seller's own window, to the millisecond, and the default when they set none", () => {
  assert.equal(codeOf(check("RETURN", facts(YES), at(19))), "ok");
  assert.equal(codeOf(check("RETURN", facts(YES), at(19, 1))), "window_closed");
  assert.equal(codeOf(check("RETURN", facts({ ...YES, windowDays: 60 }), at(65))), "ok", "longer than the default counts too");
  assert.equal(codeOf(check("RETURN", facts(null), at(35))), "ok");
  assert.equal(codeOf(check("RETURN", facts(null), at(35, 1))), "window_closed");
  assert.equal(codeOf(check("RETURN", facts(YES), at(6), { ...POLICY, returns: null })), "ok", "terms the buyer was shown don't wait for the default to be set");
  assert.equal(codeOf(check("RETURN", facts(null), at(6), { ...POLICY, returns: null })), "policy_not_configured");
});

test("no returns refuses a return, and buyer protection still applies", () => {
  const r = check("RETURN", facts(NO), at(6));
  assert.equal(codeOf(r), "no_returns");
  assert.match(r.message, /never arrived or isn't as described/);
  assert.equal(codeOf(check("NOT_AS_DESCRIBED", facts(NO), at(6))), "ok");
  assert.equal(codeOf(check("NOT_RECEIVED", facts(NO), at(6))), "ok");
});

test("the case keeps the seller's terms for shipping and the fee", () => {
  const now = at(6);
  const snapshot = (kind, t) => { const f = facts(t); return C.buildSnapshot(kind, f, POLICY, check(kind, f, now).window, now); };
  assert.deepEqual(snapshot("RETURN", YES).returns, { shippingPayer: "buyer_always", restockingFeeBps: 1000 });
  assert.deepEqual(snapshot("RETURN", { ...YES, shippingPaidBy: "SELLER", restockingFeeBps: 0 }).returns, { shippingPayer: "seller_always", restockingFeeBps: 0 });
  assert.equal(snapshot("RETURN", YES).windowDays, 14);
  assert.deepEqual(snapshot("RETURN", null).returns, { shippingPayer: "seller_when_faulty", restockingFeeBps: 0 });
  assert.equal(snapshot("NOT_AS_DESCRIBED", YES).returns, null);
});

test("goods need return terms before they go to review, and services don't", () => {
  const ready = { sellerStatus: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, categoryActive: true, type: "GOODS_PHYSICAL", priceCents: 1000, depositBps: null, territoryCount: 1, imageCount: 1, hasShippingProfile: true };
  assert.deepEqual(goLiveProblems(ready), [], "a listing that's already been through isn't asked");
  for (const type of ["GOODS_PHYSICAL", "GOODS_DIGITAL"]) {
    const [problem, ...more] = goLiveProblems({ ...ready, type, returnTermsMissing: true });
    assert.match(problem, /^Set your return terms\./);
    assert.deepEqual(more, []);
  }
  assert.deepEqual(goLiveProblems({ ...ready, type: "SERVICE", priceCents: 10_000, depositBps: 2500, returnTermsMissing: true }), []);
});

test("only complete, plain return terms can be saved", () => {
  const parse = (returns, type = "GOODS_PHYSICAL") => listingSchema({ preview: false }).safeParse({ type, title: "A", description: "B", categoryId: "c", priceCents: 1000, returns });
  const message = (r) => r.error.issues[0].message;
  assert.equal(parse(YES).success, true);
  assert.equal(parse({ accepted: false }).success, true);
  assert.match(message(parse({ ...YES, windowDays: null })), /how many days/);
  assert.match(message(parse({ ...YES, shippingPaidBy: null })), /who pays/);
  for (const bad of [{ windowDays: 0 }, { windowDays: 366 }, { windowDays: 1.5 }, { restockingFeeBps: 5001 }, { restockingFeeBps: -1 }, { shippingPaidBy: "SOMEONE" }, { extra: 1 }]) assert.equal(parse({ ...YES, ...bad }).success, false, JSON.stringify(bad));
  assert.equal(parse({ accepted: false, windowDays: 14 }).success, false);
  assert.match(message(parse(YES, "SERVICE")), /cancellation rules/);
  for (const note of ["See www.example.com", "https://evil.test/x", "<b>Bold</b>", "x".repeat(501)]) assert.equal(parse({ ...YES, note }).success, false, note.slice(0, 20));
  assert.equal(parse({ ...YES, note: "  Keep the box.  " }).data.returns.note, "Keep the box.");
  assert.deepEqual(returnColumns(parse(null).data), { returnsAccepted: null, returnWindowDays: null, returnShippingPaidBy: null, restockingFeeBps: null, returnNote: null });
  assert.deepEqual(returnColumns(parse({ ...YES, note: "Keep the box." }).data), { returnsAccepted: true, returnWindowDays: 14, returnShippingPaidBy: "BUYER", restockingFeeBps: 1000, returnNote: "Keep the box." });
});

test("the form sends what was typed and reads it back", () => {
  const draft = (returns) => ({ ...form.emptyDraft("GOODS_PHYSICAL"), title: "A", description: "B", categoryId: "c", price: "10", returns: { ...form.emptyReturns(), ...returns } });
  const built = form.buildListingPayload(draft({ accepted: "yes", windowDays: "14", shippingPaidBy: "BUYER", feePercent: "10", note: "Keep the box" }));
  assert.deepEqual(built.payload.returns, { ...YES, note: "Keep the box" });
  assert.equal(form.buildListingPayload(draft({})).payload.returns, null, "a draft can wait");
  assert.deepEqual(form.buildListingPayload(draft({ accepted: "no", windowDays: "14" })).payload.returns, { accepted: false, windowDays: null, shippingPaidBy: null, restockingFeeBps: null, note: null });
  assert.match(form.buildListingPayload(draft({ accepted: "yes", shippingPaidBy: "BUYER" })).error, /how many days/);
  assert.match(form.buildListingPayload(draft({ accepted: "yes", windowDays: "14" })).error, /return shipping/);
  assert.match(form.buildListingPayload(draft({ accepted: "yes", windowDays: "14", shippingPaidBy: "SELLER", feePercent: "51" })).error, /up to 50/);
  assert.equal(form.buildListingPayload({ ...draft({ accepted: "yes" }), type: "SERVICE", service: { ...form.emptyService(), durationMinutes: "60", depositPercent: "50" } }).payload.returns, null);
  const row = { type: "GOODS_PHYSICAL", title: "A", description: "B", categoryId: "c", priceCents: 1000, handlingDays: null, shippingProfileId: null, variants: [], media: [], serviceDetail: null, returnsAccepted: true, returnWindowDays: 14, returnShippingPaidBy: "BUYER", restockingFeeBps: 1000, returnNote: null };
  assert.deepEqual(form.buildListingPayload(form.draftFromListing(row)).payload.returns, YES);
  assert.equal(form.draftFromListing({ ...row, returnsAccepted: null }).returns.accepted, "");
});

test("the terms are part of the hash, and a line without them keeps its old one", () => {
  const plain = { snapshot: { terms: { takeRateBps: 1500 }, sources: [], agreementVersion: 1 }, termsHash: "x" };
  assert.equal(snap.withReturnTerms(plain, null), plain);
  const a = snap.withReturnTerms(plain, YES);
  assert.deepEqual(a.snapshot.returns, YES);
  assert.equal(a.termsHash, snap.hashTermsSnapshot(a.snapshot));
  assert.notEqual(a.termsHash, snap.withReturnTerms(plain, { ...YES, windowDays: 15 }).termsHash);
  assert.deepEqual(R.returnTermsFrom(JSON.parse(JSON.stringify(a.snapshot))), YES);
  for (const broken of [null, {}, { returns: 1 }, { returns: { accepted: true } }, { returns: { ...YES, windowDays: 0 } }]) assert.equal(R.returnTermsFrom(broken), null);
});

test("the words say the same thing on every page, and only when there's something to say", () => {
  assert.deepEqual(R.returnText(YES).lines, ["Returns are accepted for 14 days after delivery.", "The buyer pays for return shipping.", "The seller may ask to keep a restocking fee of 10%."]);
  assert.deepEqual(R.returnText({ ...YES, windowDays: 1, shippingPaidBy: "SELLER", restockingFeeBps: 0 }).lines, ["Returns are accepted for 1 day after delivery.", "The seller pays for return shipping."]);
  assert.match(R.returnText(NO).lines.join(" "), /doesn't take returns.*never arrives/);
  assert.equal(R.returnText(null), null);
  const cols = { returnsAccepted: true, returnWindowDays: 14, returnShippingPaidBy: "BUYER", restockingFeeBps: null, returnNote: "Hi" };
  const row = { type: "GOODS_PHYSICAL", title: "A", slug: "a", description: "B", currency: "usd", priceCents: 1000, handlingDays: null, category: { name: "C", slug: "c", parent: null }, seller: { displayName: "S", slug: "s", bio: null, logoUrl: null }, media: [], shippingProfile: null, variants: [], serviceDetail: null, territories: [], ...cols };
  assert.deepEqual(store.toPublicListing(row).returns, { lines: ["Returns are accepted for 14 days after delivery.", "The buyer pays for return shipping."], note: "Hi" });
  assert.equal(store.toPublicListing({ ...row, type: "SERVICE" }).returns, null);
  assert.equal(store.toPublicListing({ ...row, returnsAccepted: null }).returns, null);
});
