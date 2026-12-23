// Run: node --test tests/unit/analytics-ranges.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
// filters.ts imports a sibling module without a file extension (as the app bundler allows).
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const {
  addDays, dayCount, dayStartUtc, eachDay, isYmd, localDate, previousPeriod, previousYear, rangeBounds, resolveRange,
} = await import("../../src/lib/analytics/ranges.ts");
const { hasFilters, parseFilters, parseReportQuery, toQueryString } = await import("../../src/lib/analytics/filters.ts");

const NY = "America/New_York";
// Wednesday 2027-03-17, 10:00 in New York (14:00 UTC)
const NOW = new Date("2027-03-17T14:00:00Z");

test("the date is read in the reporting timezone, not UTC", () => {
  assert.equal(localDate(new Date("2027-03-17T02:00:00Z"), NY), "2027-03-16"); // 10pm the night before in NY
  assert.equal(localDate(new Date("2027-03-17T14:00:00Z"), NY), "2027-03-17");
});

test("presets", () => {
  assert.deepEqual(resolveRange("today", NY, NOW), { from: "2027-03-17", to: "2027-03-17" });
  assert.deepEqual(resolveRange("yesterday", NY, NOW), { from: "2027-03-16", to: "2027-03-16" });
  assert.deepEqual(resolveRange("last7", NY, NOW), { from: "2027-03-11", to: "2027-03-17" });
  assert.deepEqual(resolveRange("last30", NY, NOW), { from: "2027-02-16", to: "2027-03-17" });
  assert.deepEqual(resolveRange("last90", NY, NOW), { from: "2026-12-18", to: "2027-03-17" });
  assert.deepEqual(resolveRange("thisMonth", NY, NOW), { from: "2027-03-01", to: "2027-03-17" });
  assert.deepEqual(resolveRange("lastMonth", NY, NOW), { from: "2027-02-01", to: "2027-02-28" });
  assert.deepEqual(resolveRange("ytd", NY, NOW), { from: "2027-01-01", to: "2027-03-17" });
});

test("last month works across a year boundary", () => {
  assert.deepEqual(resolveRange("lastMonth", NY, new Date("2027-01-10T15:00:00Z")), { from: "2026-12-01", to: "2026-12-31" });
});

test("custom ranges are validated, swapped if backwards, and fall back when absurd", () => {
  assert.deepEqual(resolveRange("custom", NY, NOW, { from: "2027-03-10", to: "2027-03-01" }), { from: "2027-03-01", to: "2027-03-10" });
  assert.deepEqual(resolveRange("custom", NY, NOW, { from: "nope", to: "2027-03-01" }), { from: "2027-02-16", to: "2027-03-17" });
  assert.deepEqual(resolveRange("custom", NY, NOW, { from: "2020-01-01", to: "2027-03-01" }), { from: "2027-02-16", to: "2027-03-17" });
  assert.equal(isYmd("2027-02-30"), false);
  assert.equal(isYmd("2028-02-29"), true);
});

test("comparison periods", () => {
  const r = { from: "2027-03-11", to: "2027-03-17" };
  assert.deepEqual(previousPeriod(r), { from: "2027-03-04", to: "2027-03-10" });
  assert.equal(dayCount(previousPeriod(r)), dayCount(r));
  assert.deepEqual(previousYear(r), { from: "2026-03-11", to: "2026-03-17" });
  assert.deepEqual(previousYear({ from: "2028-02-29", to: "2028-02-29" }), { from: "2027-02-28", to: "2027-02-28" });
});

test("day boundaries respect daylight saving", () => {
  const spring = rangeBounds({ from: "2027-03-14", to: "2027-03-14" }, NY); // clocks jump forward
  assert.equal(spring.start.toISOString(), "2027-03-14T05:00:00.000Z");
  assert.equal((spring.end - spring.start) / 3_600_000, 23);
  const fall = rangeBounds({ from: "2027-11-07", to: "2027-11-07" }, NY); // clocks fall back
  assert.equal((fall.end - fall.start) / 3_600_000, 25);
  assert.equal(dayStartUtc("2027-07-01", NY).toISOString(), "2027-07-01T04:00:00.000Z");
  assert.equal(dayStartUtc("2027-01-15", NY).toISOString(), "2027-01-15T05:00:00.000Z");
  assert.equal(dayStartUtc("2027-01-15", "UTC").toISOString(), "2027-01-15T00:00:00.000Z");
});

test("day helpers", () => {
  assert.deepEqual(eachDay({ from: "2027-02-27", to: "2027-03-02" }), ["2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02"]);
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
});

test("filters keep only known values", () => {
  const f = parseFilters({ channel: "email", device: "tablet", region: "ny", country: "us", visitor: "new", auth: "member", landing: "/join", campaign: "Spring-27", source: "news letter" });
  assert.deepEqual(f, { channel: "email", device: "tablet", region: "NY", country: "US", visitor: "new", auth: "member", landing: "/join", campaign: "spring-27", source: "news letter" });
  assert.deepEqual(parseFilters({ channel: "'; DROP TABLE x;--", device: "toaster", region: "NEW YORK", landing: "join", campaign: "x".repeat(200), source: ["a", "b"] }), { source: "a" });
  assert.equal(hasFilters({}), false);
});

test("a full report query is parsed and round-trips", () => {
  const q = parseReportQuery({ preset: "last7", compare: "year", channel: "email", page: "3", pageSize: "50", sort: "sessions", dir: "asc", q: " blog " }, NY, NOW);
  assert.equal(q.preset, "last7");
  assert.deepEqual(q.compareRange, { from: "2026-03-11", to: "2026-03-17" });
  assert.equal(q.page, 3); assert.equal(q.pageSize, 50); assert.equal(q.dir, "asc"); assert.equal(q.search, "blog");
  assert.equal(toQueryString(q), "preset=last7&compare=year&channel=email&page=3&pageSize=50&sort=sessions&dir=asc&q=blog");
  const d = parseReportQuery({}, NY, NOW);
  assert.equal(d.preset, "last30"); assert.equal(d.compare, "previous"); assert.equal(toQueryString(d), "");
  assert.equal(parseReportQuery({ pageSize: "9999", page: "-4", sort: "a;b" }, NY, NOW).pageSize, 25);
  assert.equal(parseReportQuery({ compare: "none" }, NY, NOW).compareRange, null);
});
