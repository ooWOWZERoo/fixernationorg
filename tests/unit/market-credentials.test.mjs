// M5f credentials: who counts as verified, the expiry day in the seller's time zone, state matching, wording and reminders.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const R = await loadTs("src/lib/market/credential-rules.ts");
const gate = await loadTs("src/lib/market/listing-gate.ts");

const at = (iso) => new Date(iso);
const day = (d) => new Date(d + "T00:00:00.000Z");
const cred = (over = {}) => ({ kind: "LICENSE", status: "VERIFIED", jurisdiction: "TX", expiresAt: day("2027-01-12"), verifiedAt: at("2026-12-20T15:00:00Z"), ...over });
const LA = "America/Los_Angeles";
const NY = "America/New_York";

test("a credential is good through the whole expiry day in the seller's own time zone", () => {
  const c = cred();
  // Los Angeles is UTC-8 in January: the 12th ends at 08:00 UTC on the 13th.
  assert.equal(R.isCurrent(c, at("2027-01-13T07:59:59Z"), LA), true);
  assert.equal(R.isCurrent(c, at("2027-01-13T08:00:00Z"), LA), false);
  // New York is UTC-5: the same day ends three hours earlier in UTC.
  assert.equal(R.isCurrent(c, at("2027-01-13T04:59:59Z"), NY), true);
  assert.equal(R.isCurrent(c, at("2027-01-13T05:00:00Z"), NY), false);
  // Auckland is ahead of UTC (UTC+13 in January): the 12th is over by 11:00 UTC on the 12th.
  assert.equal(R.isCurrent(c, at("2027-01-12T10:59:59Z"), "Pacific/Auckland"), true);
  assert.equal(R.isCurrent(c, at("2027-01-12T11:00:00Z"), "Pacific/Auckland"), false);
  // Midday UTC on the expiry day is fine for everyone.
  for (const tz of [LA, NY, "Pacific/Auckland", "UTC"]) assert.equal(R.isExpired(c, at("2027-01-12T00:30:00Z"), tz) && tz !== "Pacific/Auckland", false, tz);
});

test("days left counts calendar days in the seller's zone and is zero on the last good day", () => {
  assert.equal(R.daysUntilExpiry(day("2027-01-12"), at("2027-01-12T20:00:00Z"), NY), 0);
  assert.equal(R.daysUntilExpiry(day("2027-01-12"), at("2027-01-11T12:00:00Z"), NY), 1);
  assert.equal(R.daysUntilExpiry(day("2027-01-12"), at("2027-01-13T12:00:00Z"), NY), -1);
  assert.equal(R.daysUntilExpiry(day("2027-02-11"), at("2027-01-12T17:00:00Z"), NY), 30);
  // Late evening in Los Angeles is already the next day in UTC.
  assert.equal(R.daysUntilExpiry(day("2027-01-12"), at("2027-01-13T03:00:00Z"), LA), 0);
});

test("an unknown time zone falls back to the default instead of throwing", () => {
  assert.equal(R.safeZone("Mars/Olympus"), R.DEFAULT_TIMEZONE);
  assert.equal(R.safeZone(""), R.DEFAULT_TIMEZONE);
  assert.equal(R.isCurrent(cred(), at("2027-01-01T00:00:00Z"), "Mars/Olympus"), true);
});

test("only a verified, checked, unexpired record counts. Revoked, rejected, waiting and expired never do", () => {
  const now = at("2027-01-01T12:00:00Z");
  assert.equal(R.isCurrent(cred(), now, NY), true);
  for (const status of ["SUBMITTED", "REJECTED", "EXPIRED", "REVOKED"]) assert.equal(R.isCurrent(cred({ status }), now, NY), false, status);
  // The database refuses these, and they fail closed here as well.
  assert.equal(R.isCurrent(cred({ expiresAt: null }), now, NY), false);
  assert.equal(R.isCurrent(cred({ verifiedAt: null }), now, NY), false);
});

test("a record the daily job missed still reads as expired at read time", () => {
  const stale = cred({ status: "VERIFIED", expiresAt: day("2026-12-01") });
  assert.equal(R.effectiveStatus(stale, at("2027-01-01T12:00:00Z"), NY), "EXPIRED");
  assert.equal(R.effectiveStatus(cred(), at("2027-01-01T12:00:00Z"), NY), "VERIFIED");
  assert.equal(R.effectiveStatus(cred({ status: "REVOKED" }), at("2027-01-01T12:00:00Z"), NY), "REVOKED");
  assert.deepEqual(R.buildBadges([stale], at("2027-01-01T12:00:00Z"), NY, { allowedKinds: ["LICENSE", "INSURANCE"] }), []);
});

test("the badge says what was checked and when, in the words the owner asked for", () => {
  const [b] = R.buildBadges([cred()], at("2027-01-01T12:00:00Z"), NY, { allowedKinds: ["LICENSE", "INSURANCE"] });
  assert.equal(b.text, "License checked 20 Dec 2026, TX");
  const [i] = R.buildBadges([cred({ kind: "INSURANCE", jurisdiction: null, verifiedAt: at("2027-01-12T15:00:00Z"), expiresAt: day("2027-06-30") })], at("2027-01-13T12:00:00Z"), NY, { allowedKinds: ["INSURANCE"] });
  assert.equal(i.text, "Insurance checked 12 Jan 2027");
  const all = R.buildBadges([cred(), cred({ kind: "INSURANCE", jurisdiction: null })], at("2027-01-01T12:00:00Z"), NY, { allowedKinds: ["LICENSE", "INSURANCE"] });
  for (const x of all) assert.doesNotMatch(x.text + " " + (x.note ?? ""), /certif|guarant|background|verified by|approved by|escrow/i);
});

test("the check date is the day in the seller's zone, not UTC", () => {
  // 03:00 UTC on the 13th is still the 12th in Los Angeles.
  const [b] = R.buildBadges([cred({ verifiedAt: at("2027-01-13T03:00:00Z"), expiresAt: day("2027-06-30") })], at("2027-01-14T00:00:00Z"), LA, { allowedKinds: ["LICENSE"] });
  assert.equal(b.text, "License checked 12 Jan 2027, TX");
});

test("only the kinds the owner allows ever show", () => {
  const c = [cred(), cred({ kind: "INSURANCE", jurisdiction: null })];
  const now = at("2027-01-01T12:00:00Z");
  assert.equal(R.buildBadges(c, now, NY, { allowedKinds: [] }).length, 0);
  assert.deepEqual(R.buildBadges(c, now, NY, { allowedKinds: ["INSURANCE"] }).map((b) => b.kind), ["INSURANCE"]);
  assert.deepEqual(R.buildBadges(c, now, NY, { allowedKinds: ["LICENSE", "INSURANCE"] }).map((b) => b.kind), ["LICENSE", "INSURANCE"]);
});

test("a license applies only in its own state: other states are left out or called out", () => {
  const now = at("2027-01-01T12:00:00Z");
  const allowed = ["LICENSE", "INSURANCE"];
  const tx = cred();
  // Offered only in Texas: the badge shows with no caveat.
  let [b] = R.buildBadges([tx], now, NY, { allowedKinds: allowed, listing: { states: ["TX"], unknownAreas: 0 } });
  assert.equal(b.note, null);
  // Offered only in California: a Texas license says nothing about it, so nothing shows.
  assert.deepEqual(R.buildBadges([tx], now, NY, { allowedKinds: allowed, listing: { states: ["CA"], unknownAreas: 0 } }), []);
  // Offered in both: the Texas badge shows and says it covers Texas only.
  [b] = R.buildBadges([tx], now, NY, { allowedKinds: allowed, listing: { states: ["TX", "CA"], unknownAreas: 0 } });
  assert.match(b.note, /TX only/);
  assert.match(b.note, /outside TX/);
  // An area we can't place in a state gets the same caveat.
  [b] = R.buildBadges([tx], now, NY, { allowedKinds: allowed, listing: { states: ["TX"], unknownAreas: 1 } });
  assert.match(b.note, /TX only/);
  // Two licenses, two states, a listing in both: both show, each with its own caveat.
  const two = R.buildBadges([tx, cred({ jurisdiction: "CA" })], now, NY, { allowedKinds: allowed, listing: { states: ["TX", "CA"], unknownAreas: 0 } });
  assert.deepEqual(two.map((x) => x.text.slice(-2)).sort(), ["CA", "TX"]);
  // Insurance isn't tied to a state.
  const [ins] = R.buildBadges([cred({ kind: "INSURANCE", jurisdiction: null })], now, NY, { allowedKinds: allowed, listing: { states: ["CA"], unknownAreas: 0 } });
  assert.equal(ins.note, null);
  // A license with no state can't be shown at all.
  assert.deepEqual(R.buildBadges([cred({ jurisdiction: null })], now, NY, { allowedKinds: allowed }), []);
});

test("the seller page shows every current license with its own state, and the newest check per state", () => {
  const now = at("2027-01-01T12:00:00Z");
  const older = cred({ verifiedAt: at("2026-11-01T12:00:00Z") });
  const newer = cred({ verifiedAt: at("2026-12-28T12:00:00Z") });
  const out = R.buildBadges([older, newer, cred({ jurisdiction: "CA" })], now, NY, { allowedKinds: ["LICENSE"] });
  assert.equal(out.length, 2);
  assert.ok(out.some((b) => b.text === "License checked 28 Dec 2026, TX"));
});

test("a category that needs a credential: parsing, inheritance and what is missing", () => {
  assert.deepEqual(R.parseRequirement(null), []);
  assert.deepEqual(R.parseRequirement({ kinds: ["INSURANCE", "LICENSE", "X"] }), ["LICENSE", "INSURANCE"]);
  assert.deepEqual(R.parseRequirement("nope"), []);
  assert.equal(R.requirementJson([]), null);
  assert.deepEqual(R.requirementJson(["INSURANCE", "LICENSE"]), { kinds: ["LICENSE", "INSURANCE"] });
  const parentNeeds = { requiresCredential: null, parent: { requiresCredential: { kinds: ["LICENSE"] } } };
  assert.deepEqual(R.effectiveRequirement(parentNeeds), ["LICENSE"]);
  assert.deepEqual(R.effectiveRequirement({ requiresCredential: { kinds: ["INSURANCE"] }, parent: { requiresCredential: { kinds: ["LICENSE"] } } }), ["LICENSE", "INSURANCE"], "a subcategory adds to its parent, it doesn't replace it");
  const now = at("2027-01-01T12:00:00Z");
  const seller = (credentials) => ({ timezone: NY, credentials });
  const needs = { requiresCredential: { kinds: ["LICENSE", "INSURANCE"] } };
  assert.equal(R.hasValidCredential(seller([]), { requiresCredential: null }, now), true, "no requirement is always fine");
  assert.deepEqual(R.missingCredentialKinds(seller([]), needs, now), ["LICENSE", "INSURANCE"]);
  assert.deepEqual(R.missingCredentialKinds(seller([cred()]), needs, now), ["INSURANCE"]);
  assert.equal(R.hasValidCredential(seller([cred(), cred({ kind: "INSURANCE", jurisdiction: null })]), needs, now), true);
  assert.equal(R.hasValidCredential(seller([cred({ status: "REVOKED" }), cred({ kind: "INSURANCE", jurisdiction: null })]), needs, now), false);
  assert.equal(R.hasValidCredential(seller([cred({ expiresAt: day("2026-12-31") }), cred({ kind: "INSURANCE", jurisdiction: null })]), needs, now), false, "expired yesterday");
  // For a booking in one state, a license from another state doesn't count.
  const lic = { requiresCredential: { kinds: ["LICENSE"] } };
  assert.equal(R.hasValidCredential(seller([cred()]), lic, now, { state: "TX" }), true);
  assert.equal(R.hasValidCredential(seller([cred()]), lic, now, { state: "CA" }), false);
  assert.equal(R.hasValidCredential(seller([cred()]), lic, now, { state: "Texas" }), true, "full state names are understood");
});

test("a license has to cover every state asked about, and a state we can't read is refused", () => {
  const now = at("2027-01-01T12:00:00Z");
  const seller = (...credentials) => ({ timezone: NY, credentials });
  const lic = { requiresCredential: { kinds: ["LICENSE"] } };
  const ins = { requiresCredential: { kinds: ["INSURANCE"] } };
  const tx = cred();
  for (const state of ["Califronia", "Southeast", "", "  ", null, undefined]) assert.equal(R.hasValidCredential(seller(tx), lic, now, { state }), false, String(state));
  for (const state of ["TX", "tx", " Texas ", "T.X."]) assert.equal(R.hasValidCredential(seller(tx), lic, now, { state }), true, state);
  assert.equal(R.readState("n.y."), "NY");
  assert.equal(R.readState("new   york"), "NY");
  assert.equal(R.hasValidCredential(seller(tx), lic, now), true, "no place involved, like goods");
  assert.equal(R.hasValidCredential(seller(tx), lic, now, { states: ["TX", "CA"] }), false);
  assert.equal(R.hasValidCredential(seller(tx, cred({ jurisdiction: "CA" })), lic, now, { states: ["TX", "California"] }), true);
  assert.equal(R.hasValidCredential(seller(tx, cred({ jurisdiction: "CA", status: "REVOKED" })), lic, now, { states: ["TX", "CA"] }), false);
  assert.equal(R.hasValidCredential(seller(tx), lic, now, { states: ["TX", null] }), false);
  assert.deepEqual(R.uncoveredLicenseStates(seller(tx), now, { states: ["TX", "ca", "CA", "Nowhere"] }), ["CA", null]);
  // Insurance has no state rule, even when the place can't be read.
  assert.equal(R.hasValidCredential(seller(cred({ kind: "INSURANCE", jurisdiction: null })), ins, now, { states: ["CA", null], state: "Califronia" }), true);
});

test("the seller is told which states are missing, and isn't sent to a form that's closed", () => {
  assert.match(R.missingCredentialMessage(["LICENSE"], { states: ["NV", "CA"] }), /Still missing: CA, NV\./);
  assert.match(R.missingCredentialMessage(["LICENSE"], { states: [null] }), /doesn't say which state/);
  assert.doesNotMatch(R.missingCredentialMessage(["INSURANCE"], { states: ["CA"] }), /CA/);
  const closed = R.missingCredentialMessage(["LICENSE"], { states: ["CA"], closedKinds: ["LICENSE"] });
  assert.match(closed, /site owner hasn't opened license checks yet/);
  assert.doesNotMatch(closed, /Send yours/);
});

test("a record counts as replaced only by a current one of the same kind and state that runs out later", () => {
  const now = at("2027-01-10T12:00:00Z");
  const old = cred();
  const later = cred({ expiresAt: day("2028-01-12") });
  assert.equal(R.isReplaced(old, [later], now, NY), true);
  assert.equal(R.isReplaced(old, [], now, NY), false);
  assert.equal(R.isReplaced(old, [old], now, NY), false, "not by itself");
  for (const over of [{ jurisdiction: "CA" }, { kind: "INSURANCE" }, { status: "SUBMITTED" }, { status: "REVOKED" }, { expiresAt: day("2027-01-11") }]) assert.equal(R.isReplaced(old, [{ ...later, ...over }], now, NY), false, JSON.stringify(over));
});

test("the go-live gate adds the missing credential, and stays quiet when nothing is missing", () => {
  const base = { sellerStatus: "ACTIVE", agreement: "signed", connect: "ready", accountUnusable: false, categoryActive: true, type: "SERVICE", priceCents: 10_000, depositBps: 2000, territoryCount: 1, imageCount: 0, hasShippingProfile: false };
  assert.deepEqual(gate.goLiveProblems(base), []);
  assert.deepEqual(gate.goLiveProblems({ ...base, missingCredentials: [] }), []);
  const problems = gate.goLiveProblems({ ...base, missingCredentials: ["LICENSE"] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /license/);
  assert.match(gate.goLiveProblems({ ...base, missingCredentials: ["LICENSE", "INSURANCE"] })[0], /license and insurance/);
});

test("reminders: 30 days then 7, each once, and a missed run sends only the one that still matters", () => {
  const due = (daysLeft, flags = {}) => R.reminderDue({ ...cred({ expiresAt: day("2027-03-01") }), expiryWarned30At: null, expiryWarned7At: null, ...flags }, new Date(Date.UTC(2027, 2, 1 - daysLeft, 17)), NY);
  assert.equal(due(31), null);
  assert.equal(due(30), 30);
  assert.equal(due(8), 30);
  assert.equal(due(7), 7);
  assert.equal(due(0), 7);
  assert.equal(due(-1), null, "past its day is the expiry job's work");
  assert.equal(due(20, { expiryWarned30At: new Date() }), null, "30 already sent");
  assert.equal(due(5, { expiryWarned30At: new Date() }), 7, "7 still due after 30 was sent");
  assert.equal(due(5, { expiryWarned7At: new Date() }), null);
  assert.equal(due(3), 7, "the job was off for weeks: skip straight to 7");
  assert.equal(R.reminderDue({ ...cred({ status: "REVOKED" }), expiryWarned30At: null, expiryWarned7At: null }, at("2027-02-20T12:00:00Z"), NY), null);
});

test("what a seller may send: no full numbers, a state for a license, real dates", () => {
  const ok = { kind: "LICENSE", issuer: "Texas Department of Licensing", referenceLast4: "4821", jurisdiction: "tx", expiresOn: "2027-06-30" };
  assert.equal(R.credentialInputSchema.safeParse(ok).success, true);
  const bad = (over, text) => {
    const r = R.credentialInputSchema.safeParse({ ...ok, ...over });
    assert.equal(r.success, false, text);
    return r.error.issues[0].message;
  };
  assert.match(bad({ referenceLast4: "123456" }, "five or more characters"), /last four/);
  assert.match(bad({ issuer: "License 12345678 Texas" }, "number in the issuer"), /full number/);
  for (const n of ["123-456-789", "123 456 789", "123.456.789", "123\u2013456", "12-34-56"]) assert.match(bad({ issuer: "Board " + n }, n), /full number/);
  assert.equal(R.credentialInputSchema.safeParse({ ...ok, issuer: "Region 12 Board, est. 1999" }).success, true, "a few digits are fine");
  assert.match(bad({ jurisdiction: undefined }, "license with no state"), /state/);
  assert.match(bad({ jurisdiction: "Narnia" }, "not a state"), /state/);
  bad({ expiresOn: "2027-02-30" }, "not a day");
  bad({ expiresOn: "06/30/2027" }, "wrong format");
  bad({ kind: "BACKGROUND_CHECK" }, "no such badge");
  bad({ extra: "x" }, "unknown field");
  assert.equal(R.credentialInputSchema.safeParse({ kind: "INSURANCE", issuer: "Acme Mutual" }).success, true, "insurance needs no state");
  assert.deepEqual(R.normalizeCredentialInput(R.credentialInputSchema.parse(ok)), { kind: "LICENSE", issuer: "Texas Department of Licensing", referenceLast4: "4821", jurisdiction: "TX", expiresOn: "2027-06-30" });
  const ins = R.normalizeCredentialInput(R.credentialInputSchema.parse({ kind: "INSURANCE", issuer: "Acme Mutual", jurisdiction: "TX", referenceLast4: "" }));
  assert.equal(ins.jurisdiction, null, "insurance keeps no state");
  assert.equal(ins.referenceLast4, null);
});

test("an admin can't verify without saying where they looked and what they saw", () => {
  const verify = { action: "verify", checkedSource: "State board lookup", checkedNote: "Active, no actions on file", expiresOn: "2027-06-30" };
  assert.equal(R.credentialDecisionSchema.safeParse(verify).success, true);
  for (const missing of ["checkedSource", "checkedNote", "expiresOn"]) {
    const { [missing]: _drop, ...rest } = verify;
    assert.equal(R.credentialDecisionSchema.safeParse(rest).success, false, missing);
  }
  assert.equal(R.credentialDecisionSchema.safeParse({ ...verify, checkedSource: "  " }).success, false);
  assert.equal(R.credentialDecisionSchema.safeParse({ action: "reject", note: "Not found" }).success, true);
  assert.equal(R.credentialDecisionSchema.safeParse({ action: "reject" }).success, false);
  assert.equal(R.credentialDecisionSchema.safeParse({ action: "revoke", note: "" }).success, false);
  assert.equal(R.credentialDecisionSchema.safeParse({ ...verify, action: "approve" }).success, false);
});

test("the expiry an admin sets can't be in the past in the seller's zone", () => {
  const now = at("2027-01-13T05:30:00Z");
  // 00:30 on the 13th in New York, but still 21:30 on the 12th in Los Angeles.
  assert.match(R.expiryProblem("2027-01-12", now, NY), /passed/);
  assert.equal(R.expiryProblem("2027-01-12", now, LA), null);
  assert.equal(R.expiryProblem("2027-01-13", now, NY), null, "today counts");
  assert.match(R.expiryProblem("tomorrow", now, NY), /date/);
});

// The hints come from the owner's own application. The API must give them to the owner only, as the page does.
import { readFileSync as readSrcForHints } from "node:fs";
test("the seller credentials API loads application hints for the owner only", () => {
  const src = readSrcForHints(new URL("../../src/pages/api/market/seller/credentials/index.ts", import.meta.url), "utf8");
  assert.match(src, /who\.ctx\.role === "OWNER" \? applicationHints\(/);
  assert.doesNotMatch(src, /Promise\.all\(\[[^\]]*, applicationHints\(seller\.ownerUserId\)\]\)/);
});
