// Run: node --test tests/unit/command-search.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  rankPalette, scorePage, isSearchableQuery, pushRecent, toggleFavorite,
  parseStringList, parseRecentList, MAX_TOTAL_RESULTS, MAX_PAGE_RESULTS, MAX_RECENT,
} from "../../src/lib/command-search.ts";

const pages = [
  { href: "/admin/users", label: "Users", group: "Members" },
  { href: "/admin/applications", label: "Applications", group: "Members" },
  { href: "/admin/contacts", label: "Contacts", group: "CRM" },
  { href: "/admin/campaigns", label: "Campaigns", group: "CRM" },
  { href: "/admin/contact", label: "Contact", group: "Community" },
  { href: "/admin/email-templates", label: "Email templates", group: "CRM" },
  { href: "/admin/audit", label: "Audit log", group: "System" },
];
const rec = (n, type = "Contact") => ({ type, id: String(n), title: `Person ${n}`, subtitle: "a@b.c", href: `/admin/contacts/${n}` });
const run = (o) => rankPalette({ pages, query: "", favorites: [], recent: [], records: [], ...o });

test("queries under two characters are not searchable", () => {
  assert.equal(isSearchableQuery(" a "), false);
  assert.equal(isSearchableQuery("ab"), true);
});

test("exact beats prefix beats word-start beats contains beats group", () => {
  const p = { href: "/x", label: "Email templates", group: "CRM" };
  assert.equal(scorePage(p, "email templates"), 100);
  assert.equal(scorePage(p, "email"), 80);
  assert.equal(scorePage(p, "templ"), 60);
  assert.equal(scorePage(p, "mpl"), 40);
  assert.equal(scorePage(p, "crm"), 20);
  assert.equal(scorePage(p, "zzz"), 0);
});

test("empty query shows pinned first, then recent without repeats", () => {
  const out = run({
    favorites: ["/admin/audit"],
    recent: [{ href: "/admin/audit", label: "Audit log" }, { href: "/admin/users", label: "Users" }],
  });
  assert.deepEqual(out.map((i) => [i.section, i.href]), [
    ["Pinned", "/admin/audit"],
    ["Recent", "/admin/users"],
  ]);
});

test("empty query with no history lists the first pages", () => {
  const out = run({});
  assert.ok(out.length > 0 && out.length <= MAX_PAGE_RESULTS);
  assert.equal(out[0].section, "Pages");
});

test("empty query ignores pinned hrefs that no longer exist", () => {
  const out = run({ favorites: ["/admin/gone"] });
  assert.equal(out.every((i) => i.href !== "/admin/gone"), true);
});

test("a recent record page shows with its saved label", () => {
  const out = run({ recent: [{ href: "/admin/contacts/9", label: "Person 9", subtitle: "Contact" }] });
  assert.equal(out[0].label, "Person 9");
  assert.equal(out[0].isPage, false);
});

test("a better text match beats a pinned weaker match", () => {
  const out = run({ query: "contact", favorites: ["/admin/email-templates"] });
  assert.equal(out[0].href, "/admin/contact"); // exact
  assert.equal(out[1].href, "/admin/contacts"); // prefix
});

test("pinned page wins a tie", () => {
  const out = run({ query: "ca", favorites: ["/admin/campaigns"] });
  const hrefs = out.map((i) => i.href);
  assert.ok(hrefs.indexOf("/admin/campaigns") < hrefs.indexOf("/admin/contacts") || !hrefs.includes("/admin/contacts"));
  assert.equal(out[0].pinned, true);
});

test("records come after pages and the total is capped", () => {
  const records = Array.from({ length: 30 }, (_, i) => rec(i));
  const out = run({ query: "con", records });
  assert.ok(out.length <= MAX_TOTAL_RESULTS);
  const firstRecord = out.findIndex((i) => i.section === "Records");
  assert.ok(firstRecord > 0);
  assert.ok(out.slice(firstRecord).every((i) => i.section === "Records"));
});

test("records are dropped when there is no room and duplicates collapse", () => {
  const out = run({ query: "zzzz", records: [rec(1), rec(1)] });
  assert.equal(out.length, 1);
});

test("record secondary line names the type", () => {
  const out = run({ query: "zzzz", records: [rec(1, "User")] });
  assert.equal(out[0].secondary, "User, a@b.c");
});

test("pushRecent moves repeats to the front and caps the list", () => {
  let l = [];
  for (let i = 0; i < 10; i++) l = pushRecent(l, { href: `/admin/p${i}`, label: String(i) });
  assert.equal(l.length, MAX_RECENT);
  l = pushRecent(l, { href: "/admin/p7", label: "7" });
  assert.equal(l[0].href, "/admin/p7");
  assert.equal(l.filter((e) => e.href === "/admin/p7").length, 1);
});

test("toggleFavorite adds then removes", () => {
  const a = toggleFavorite([], "/admin/users");
  assert.deepEqual(a, ["/admin/users"]);
  assert.deepEqual(toggleFavorite(a, "/admin/users"), []);
});

test("stored values that are junk are ignored", () => {
  assert.deepEqual(parseStringList("not json"), []);
  assert.deepEqual(parseStringList('{"a":1}'), []);
  assert.deepEqual(parseStringList('["/a",3]'), ["/a"]);
  assert.deepEqual(parseRecentList('[{"href":"https://evil.example","label":"x"},{"href":"/admin/a","label":"A"}]'), [
    { href: "/admin/a", label: "A" },
  ]);
  assert.deepEqual(parseRecentList(null), []);
});
