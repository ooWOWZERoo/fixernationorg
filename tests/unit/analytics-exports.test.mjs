// Run: node --test tests/unit/analytics-exports.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const { csvCell, toCsv } = await import("../../src/lib/analytics/csv.ts");
const { formatValue, KPI_DEFS, labelFor } = await import("../../src/lib/analytics/labels.ts");

test("csv cells are quoted when needed and cannot run as a formula", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell('a "quote", and comma'), '"a ""quote"", and comma"');
  assert.equal(csvCell("line\nbreak"), '"line\nbreak"');
  assert.equal(csvCell("=HYPERLINK(\"http://evil\")"), `"'=HYPERLINK(""http://evil"")"`);
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("@sum"), "'@sum");
  assert.equal(csvCell(-5), "-5", "real negative numbers stay numbers");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(NaN), "");
});

test("a table is written with a header and CRLF rows", () => {
  const out = toCsv([{ key: "a", label: "A" }, { key: "b", label: "B, two" }], [{ a: 1, b: "x" }, { a: null, b: "=1" }]);
  assert.equal(out, 'A,"B, two"\r\n1,x\r\n,\'=1\r\n');
});

test("numbers are shown the way people read them", () => {
  assert.equal(formatValue(null, "count"), "Not available");
  assert.equal(formatValue(1234.4, "count"), "1,234");
  assert.equal(formatValue(0.4, "percent"), "40%");
  assert.equal(formatValue(2.5, "percentPoints"), "2.5%");
  assert.equal(formatValue(1.3, "decimal"), "1.3");
  assert.equal(formatValue(45, "seconds"), "45s");
  assert.equal(formatValue(125, "seconds"), "2m 05s");
  assert.equal(formatValue(0, "count"), "0");
});

test("every metric has a plain definition", () => {
  for (const d of KPI_DEFS) assert.ok(d.description.length > 20, d.key);
  assert.ok(new Set(KPI_DEFS.map((d) => d.key)).size === KPI_DEFS.length);
  assert.equal(KPI_DEFS.find((d) => d.key === "bounceRate").better, "down");
});

test("labels are friendly and null is not set", () => {
  assert.equal(labelFor("channel", "organic_search"), "Search");
  assert.equal(labelFor("device", "mobile"), "Phone");
  assert.equal(labelFor("country", null), "Not set");
  assert.equal(labelFor("browser", "Firefox"), "Firefox");
});
