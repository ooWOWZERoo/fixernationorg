"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { signInDestination } = require("./signin-destination.cjs");
const origin = "https://fixernation-preview.vercel.app";
test("preserve admin destination and query/fragment", () => {
  assert.equal(signInDestination("/admin", undefined, origin), "/admin");
  assert.equal(signInDestination("/admin/users?q=member#results", undefined, origin), "/admin/users?q=member#results");
});
test("honour legacy from and same-origin absolute callbacks", () => {
  assert.equal(signInDestination(undefined, "/admin", origin), "/admin");
  assert.equal(signInDestination(origin + "/account/home", undefined, origin), "/account/home");
  assert.equal(signInDestination("/account", "/admin", origin), "/account");
});
test("reject external, malformed and ambiguous redirects", () => {
  for (const value of ["https://fixernation.org/admin", "//evil.example/admin", "javascript:alert(1)", "\\evil.example", origin + "//evil.example", "https://user@" + new URL(origin).hostname + "/admin"]) {
    assert.equal(signInDestination(value, undefined, origin), "/", value);
  }
  assert.equal(signInDestination(["/admin", "/account"], undefined, origin), "/");
  assert.equal(signInDestination(undefined, undefined, origin), "/");
});
