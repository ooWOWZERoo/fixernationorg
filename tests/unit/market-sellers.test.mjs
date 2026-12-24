import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const { slugProblem, isTimeZone, canChangeStatus, hasSellerRole } = await loadTs("src/lib/market/seller-rules.ts");

test("slugs are lowercase and reserved words are blocked", () => {
  for (const ok of ["abc", "jane-doe-2", "administrator", "cart-shop"]) assert.equal(slugProblem(ok), null, ok);
  for (const bad of ["admin", "cart", "api", "Jane", "a b c", "-abc", "abc-", "a--b", "ab", "a".repeat(61), "caf\u00e9", "abc/def"]) assert.notEqual(slugProblem(bad), null, bad);
});

test("time zones must be IANA names", () => {
  assert.equal(isTimeZone("America/New_York"), true);
  assert.equal(isTimeZone("UTC"), true);
  for (const bad of ["", "Mars/Base", "+05:00"]) assert.equal(isTimeZone(bad), false, bad);
});

test("status changes: only active sellers can be suspended, closed is final", () => {
  const all = ["DRAFT", "ACTIVE", "SUSPENDED", "CLOSED"];
  const allowed = all.flatMap((a) => all.filter((b) => canChangeStatus(a, b)).map((b) => a + ">" + b));
  assert.deepEqual(allowed, ["DRAFT>ACTIVE", "DRAFT>CLOSED", "ACTIVE>SUSPENDED", "ACTIVE>CLOSED", "SUSPENDED>ACTIVE", "SUSPENDED>CLOSED"]);
});

test("role ranking", () => {
  assert.equal(hasSellerRole("OWNER", "MANAGER"), true);
  assert.equal(hasSellerRole("MANAGER", "MANAGER"), true);
  assert.equal(hasSellerRole("STAFF", "MANAGER"), false);
  assert.equal(hasSellerRole("MANAGER", "OWNER"), false);
});
