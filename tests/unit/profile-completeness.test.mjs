// Run: node --test tests/unit/profile-completeness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { profileCompleteness } from "../../src/lib/profile-completeness.ts";

const empty = { username: "", headline: "", bio: "", location: "", avatarUrl: "" };

test("an empty profile has nothing done and five things missing, in form order", () => {
  const r = profileCompleteness(empty);
  assert.equal(r.done, 0);
  assert.equal(r.total, 5);
  assert.deepEqual(r.missing.map((m) => m.id), ["avatarUrl", "username", "headline", "bio", "location"]);
});

test("each filled field counts once", () => {
  const r = profileCompleteness({ ...empty, username: "sam", headline: "Coach" });
  assert.equal(r.done, 2);
  assert.deepEqual(r.missing.map((m) => m.id), ["avatarUrl", "bio", "location"]);
});

test("whitespace-only does not count as filled", () => {
  const r = profileCompleteness({ ...empty, bio: "   \n " });
  assert.equal(r.done, 0);
});

test("a full profile has nothing missing", () => {
  const r = profileCompleteness({ username: "a", headline: "b", bio: "c", location: "d", avatarUrl: "e" });
  assert.equal(r.done, 5);
  assert.deepEqual(r.missing, []);
});

test("every missing item links to an anchor on the form", () => {
  for (const m of profileCompleteness(empty).missing) assert.match(m.href, /^#[a-z-]+$/);
});
