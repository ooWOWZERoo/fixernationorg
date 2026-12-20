// Run: node --test tests/unit/dashboard-needs.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { needsYouRows, EMPTY_NEEDS } from "../../src/lib/insights/dashboard-needs.ts";

test("all zero means no rows (the page shows the all-clear line)", () => {
  assert.deepEqual(needsYouRows(EMPTY_NEEDS), []);
});

test("only rows with a count above zero are shown", () => {
  const rows = needsYouRows({ ...EMPTY_NEEDS, newQuestions: 2, draftReleaseNotes: 1 });
  assert.deepEqual(rows.map((r) => r.id), ["questions", "release-drafts"]);
});

test("singular and plural wording", () => {
  const one = needsYouRows({ ...EMPTY_NEEDS, pendingGroupRequests: 1 })[0];
  assert.equal(one.text, "group join request to review");
  const many = needsYouRows({ ...EMPTY_NEEDS, pendingGroupRequests: 4 })[0];
  assert.equal(many.text, "group join requests to review");
});

test("every row links somewhere", () => {
  const all = Object.fromEntries(Object.keys(EMPTY_NEEDS).map((k) => [k, 1]));
  const rows = needsYouRows(all);
  assert.equal(rows.length, 7);
  for (const r of rows) assert.match(r.href, /^\/admin\//);
});
