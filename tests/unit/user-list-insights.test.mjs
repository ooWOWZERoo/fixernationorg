// Run: node --test tests/unit/user-list-insights.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUserFilter, summarizeUsers, filterUsers, userNotes, isRecent } from "../../src/lib/user-list-insights.ts";

const NOW = "2026-12-20T12:00:00.000Z";
const u = (over = {}) => ({
  name: "Pat Lee",
  email: "pat@example.org",
  adminRole: "NONE",
  createdAt: "2026-01-01T00:00:00.000Z",
  emailVerified: "2026-01-02T00:00:00.000Z",
  hasMembership: false,
  ...over,
});

test("parseUserFilter accepts known values and falls back to all", () => {
  assert.equal(parseUserFilter("unverified"), "unverified");
  assert.equal(parseUserFilter(["staff", "x"]), "staff");
  assert.equal(parseUserFilter("nope"), "all");
  assert.equal(parseUserFilter(undefined), "all");
});

test("recent means within 7 days, edge included", () => {
  assert.equal(isRecent("2026-12-13T12:00:00.000Z", NOW), true);
  assert.equal(isRecent("2026-12-13T11:59:59.000Z", NOW), false);
  assert.equal(isRecent("2026-12-20T11:00:00.000Z", NOW), true);
});

test("summary counts each group on its own", () => {
  const users = [
    u(),
    u({ emailVerified: null }),
    u({ adminRole: "ADMIN" }),
    u({ hasMembership: true }),
    u({ createdAt: "2026-12-19T00:00:00.000Z" }),
  ];
  assert.deepEqual(summarizeUsers(users, NOW), { total: 5, unverified: 1, staff: 1, membership: 1, recent: 1 });
  assert.deepEqual(summarizeUsers([], NOW), { total: 0, unverified: 0, staff: 0, membership: 0, recent: 0 });
});

test("filters select the right people", () => {
  const users = [
    u({ email: "a@x.org", emailVerified: null }),
    u({ email: "b@x.org", adminRole: "SUPER_ADMIN" }),
    u({ email: "c@x.org", hasMembership: true }),
    u({ email: "d@x.org", createdAt: "2026-12-19T00:00:00.000Z" }),
  ];
  const emails = (f) => filterUsers(users, f, "", NOW).map((x) => x.email);
  assert.deepEqual(emails("all"), ["a@x.org", "b@x.org", "c@x.org", "d@x.org"]);
  assert.deepEqual(emails("unverified"), ["a@x.org"]);
  assert.deepEqual(emails("staff"), ["b@x.org"]);
  assert.deepEqual(emails("membership"), ["c@x.org"]);
  assert.deepEqual(emails("recent"), ["d@x.org"]);
});

test("search matches name or email, ignores case and spaces, and combines with a filter", () => {
  const users = [
    u({ name: "Sam Rivera", email: "sam@x.org", emailVerified: null }),
    u({ name: null, email: "Riv@x.org" }),
    u({ name: "Other", email: "o@x.org" }),
  ];
  assert.equal(filterUsers(users, "all", "  RIV ", NOW).length, 2);
  assert.equal(filterUsers(users, "unverified", "riv", NOW).length, 1);
  assert.equal(filterUsers(users, "all", "zzz", NOW).length, 0);
});

test("notes appear only when there is something to say", () => {
  assert.deepEqual(userNotes({ total: 3, unverified: 0, staff: 0, membership: 0, recent: 0 }, 0), []);
  const n = userNotes({ total: 3, unverified: 1, staff: 0, membership: 0, recent: 0 }, 2);
  assert.equal(n.length, 2);
  assert.equal(n[0].text, "1 person has not verified an email address yet.");
  assert.equal(n[1].text, "2 test or QA accounts are hidden from this list.");
  assert.match(userNotes({ total: 9, unverified: 4, staff: 0, membership: 0, recent: 0 }, 0)[0].text, /^4 people have not verified/);
});
