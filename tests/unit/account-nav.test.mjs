// Run: node --test tests/unit/account-nav.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { navGroups, isLinkActive, activeGroupId } from "../../src/lib/account-nav.ts";

const hrefs = (role) => navGroups(role).flatMap((g) => g.links.map((l) => l.href));

test("everyone gets Journey and Account; a role adds exactly one more group", () => {
  assert.deepEqual(navGroups("CONSUMER").map((g) => g.id), ["journey", "account"]);
  assert.deepEqual(navGroups("MEMBER").map((g) => g.id), ["journey", "account"]);
  assert.deepEqual(navGroups("PROVIDER").map((g) => g.id), ["journey", "account", "business"]);
  assert.deepEqual(navGroups("AMBASSADOR").map((g) => g.id), ["journey", "account", "ambassador"]);
  assert.deepEqual(navGroups("AFFILIATE").map((g) => g.id), ["journey", "account", "affiliate"]);
});

test("no link was lost from the old navigation", () => {
  const old = [
    "/account/profile", "/account", "/account/security", "/account/billing", "/account/points",
    "/account/home", "/account/focus", "/account/my-plan", "/account/actions", "/account/pathways", "/account/challenges",
    "/account/checkin", "/account/reflections", "/account/progress", "/tune-your-brain",
  ];
  for (const h of old) assert.ok(hrefs("MEMBER").includes(h), h);
  assert.ok(hrefs("PROVIDER").includes("/account/provider/campaigns"));
  assert.ok(hrefs("AMBASSADOR").includes("/account/ambassador/materials"));
  assert.ok(hrefs("AFFILIATE").includes("/account/affiliate"));
});

test("Settings matches only /account, other links match their sub-pages", () => {
  assert.equal(isLinkActive("/account", "/account"), true);
  assert.equal(isLinkActive("/account", "/account/billing"), false);
  assert.equal(isLinkActive("/account/ambassador", "/account/ambassador/materials"), true);
  assert.equal(isLinkActive("/account/home", "/account/homestead"), false);
});

test("the group opens on the page being viewed", () => {
  const g = navGroups("AMBASSADOR");
  assert.equal(activeGroupId(g, "/account/pathways"), "journey");
  assert.equal(activeGroupId(g, "/tune-your-brain"), "journey");
  assert.equal(activeGroupId(g, "/account"), "account");
  assert.equal(activeGroupId(g, "/account/billing"), "account");
  assert.equal(activeGroupId(g, "/account/ambassador/materials"), "ambassador");
});

test("a page in no group falls back to Account", () => {
  assert.equal(activeGroupId(navGroups("MEMBER"), "/account/book-orders/[id]"), "account");
  assert.equal(activeGroupId(navGroups("MEMBER"), "/somewhere/else"), "account");
});

test("Seller shows only when asked for, whatever the role, and never from the role alone", () => {
  for (const role of ["CONSUMER", "MEMBER", "PROVIDER", "AMBASSADOR", "AFFILIATE"]) {
    const without = navGroups(role).map((g) => g.id);
    assert.ok(!without.includes("seller"), role);
    assert.deepEqual(navGroups(role, { seller: false }).map((g) => g.id), without);
    assert.deepEqual(navGroups(role, { seller: true }).map((g) => g.id), [...without, "seller"]);
  }
});

test("seller pages open the Seller group", () => {
  const g = navGroups("PROVIDER", { seller: true });
  assert.equal(activeGroupId(g, "/account/seller"), "seller");
  assert.equal(activeGroupId(g, "/account/seller/agreement"), "seller");
  for (const path of ["/account/seller/listings", "/account/seller/listings/new", "/account/seller/listings/abc", "/account/seller/shipping", "/account/seller/availability", "/account/seller/credentials", "/account/seller/orders", "/account/seller/orders/abc", "/account/seller/cases", "/account/seller/cases/abc", "/account/seller/bookings", "/account/seller/chargebacks", "/account/seller/chargebacks/abc", "/account/seller/reviews", "/account/seller/performance", "/account/seller/fees"]) assert.equal(activeGroupId(g, path), "seller", path);
  assert.deepEqual(g.find((x) => x.id === "seller").links.map((l) => l.href), ["/account/seller", "/account/seller/orders", "/account/seller/cases", "/account/seller/chargebacks", "/account/seller/reviews", "/account/seller/bookings", "/account/seller/performance", "/account/seller/fees", "/account/seller/listings", "/account/seller/shipping", "/account/seller/availability", "/account/seller/credentials"]);
  assert.equal(activeGroupId(g, "/account/business"), "business");
});

test("Cases joins Account only when it's asked for", () => {
  assert.ok(!hrefs("CONSUMER").includes("/account/market-cases"));
  const g = navGroups("CONSUMER", { marketOrders: true, marketCases: true });
  assert.deepEqual(g.find((x) => x.id === "account").links.slice(-3).map((l) => l.href), ["/account/market-orders", "/account/market-cases", "/account/market-reviews"]);
  assert.equal(activeGroupId(g, "/account/market-cases/[id]"), "account");
  assert.equal(activeGroupId(g, "/account/market-reviews"), "account");
  assert.ok(!hrefs("CONSUMER").includes("/account/market-reviews"));
});

test("Bookings joins Account only for someone who has one", () => {
  assert.ok(!hrefs("CONSUMER").includes("/account/bookings"));
  const g = navGroups("CONSUMER", { bookings: true });
  assert.ok(g.find((x) => x.id === "account").links.some((l) => l.href === "/account/bookings"));
  assert.equal(activeGroupId(g, "/account/bookings/[id]"), "account");
});

test("Market orders joins Account only for someone who has one", () => {
  for (const role of ["CONSUMER", "PROVIDER"]) {
    assert.ok(!hrefs(role).includes("/account/market-orders"));
    const account = navGroups(role, { marketOrders: true }).find((g) => g.id === "account");
    assert.equal(account.links.at(-1).href, "/account/market-orders");
    assert.equal(activeGroupId(navGroups(role, { marketOrders: true }), "/account/market-orders/[id]"), "account");
  }
});
