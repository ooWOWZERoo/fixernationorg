// Run: node --test tests/unit/analytics-ip.test.mjs
// The loader hook lets node find ./config from ip.ts without a file extension. It is registered
// here, before the imports, so the test also passes under the plain `node --test tests/unit/*.test.mjs`
// that the Preview build runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const { normalizeIp, cleanIpList, isExcludedIp, clientIpFromHeaders, cleanCity } = await import("../../src/lib/analytics/ip.ts");
const { parseConfig, DEFAULT_CONFIG, SUPER_ADMIN_ONLY_KEYS } = await import("../../src/lib/analytics/config.ts");

test("IP recording is off, and addresses are erased after 30 days, by default", () => {
  const c = parseConfig({});
  assert.equal(c.collectIpAddress, false);
  assert.equal(c.ipRetentionDays, 30);
  assert.equal(c.excludedIpAddresses, "");
  assert.equal(DEFAULT_CONFIG.collectIpAddress, false);
});

test("the three IP settings are Super Admin only", () => {
  for (const k of ["collectIpAddress", "ipRetentionDays", "excludedIpAddresses"]) {
    assert.ok(SUPER_ADMIN_ONLY_KEYS.includes(k), k);
  }
});

test("retention is held inside 1 to 395 days", () => {
  assert.equal(parseConfig({ ipRetentionDays: "0" }).ipRetentionDays, 1);
  assert.equal(parseConfig({ ipRetentionDays: 9999 }).ipRetentionDays, 395);
  assert.equal(parseConfig({ ipRetentionDays: "abc" }).ipRetentionDays, 30);
});

test("normalizeIp accepts real addresses and rejects everything else", () => {
  assert.equal(normalizeIp("203.0.113.5"), "203.0.113.5");
  assert.equal(normalizeIp(" 203.0.113.5 "), "203.0.113.5");
  assert.equal(normalizeIp("2001:DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(normalizeIp("::ffff:203.0.113.5"), "203.0.113.5");
  for (const bad of ["", "999.1.1.1", "1.2.3", "01.2.3.4", "hello", "1.2.3.4/24", "1.2.3.4, 5.6.7.8", "[::1]", "<script>", null, undefined, 42]) {
    assert.equal(normalizeIp(bad), null, String(bad));
  }
  assert.equal(normalizeIp("a".repeat(60)), null);
});

test("the exclusion list is cleaned, de-duplicated and capped", () => {
  assert.equal(cleanIpList("203.0.113.5, nonsense; 203.0.113.5 2001:DB8::1"), "203.0.113.5,2001:db8::1");
  assert.equal(cleanIpList(undefined), "");
  const many = Array.from({ length: 80 }, (_, i) => `10.0.0.${i + 1}`).join(",");
  assert.equal(cleanIpList(many).split(",").length, 50);
  assert.equal(parseConfig({ excludedIpAddresses: "1.1.1.1, x" }).excludedIpAddresses, "1.1.1.1");
});

test("an address on the list is excluded, anything else is not", () => {
  const list = "203.0.113.5,2001:db8::1";
  assert.equal(isExcludedIp("203.0.113.5", list), true);
  assert.equal(isExcludedIp("2001:db8::1", list), true);
  assert.equal(isExcludedIp("203.0.113.50", list), false, "no partial matches");
  assert.equal(isExcludedIp(null, list), false);
  assert.equal(isExcludedIp("203.0.113.5", ""), false);
});

test("the client address comes from the first forwarded entry, then real-ip, then the socket", () => {
  assert.equal(clientIpFromHeaders({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }, "10.9.9.9"), "203.0.113.5");
  assert.equal(clientIpFromHeaders({ "x-real-ip": "198.51.100.7" }, "10.9.9.9"), "198.51.100.7");
  assert.equal(clientIpFromHeaders({}, "::ffff:192.0.2.9"), "192.0.2.9");
  assert.equal(clientIpFromHeaders({ "x-forwarded-for": "not-an-ip" }, undefined), null);
  assert.equal(clientIpFromHeaders({}, undefined), null);
});

test("city names are decoded and kept short and printable", () => {
  assert.equal(cleanCity("New%20York"), "New York");
  assert.equal(cleanCity("S%C3%A3o%20Paulo"), "São Paulo");
  assert.equal(cleanCity(""), null);
  assert.equal(cleanCity(undefined), null);
  assert.equal(cleanCity("x".repeat(80)), null);
  assert.equal(cleanCity("Bad<script>City"), "BadscriptCity");
});
