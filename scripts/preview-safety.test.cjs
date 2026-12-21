"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { TEST_HOST } = require("./test-db-guard.cjs");
const { approvedPreviewOrigin, checkPreview, initializePreviewEnvironment, assertE2ETarget, assertTestStripeKey } = require("./preview-safety.cjs");
const hostname = "fixernationorg-test123ab-johnfshaw-8504s-projects.vercel.app";
const origin = "https://" + hostname;
const url = "postgresql://neondb_owner:fake@" + TEST_HOST + "/neondb?sslmode=require";
const preview = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "development", VERCEL_URL: hostname, DATABASE_URL: url };
test("only isolated Preview origin is initialized", () => {
  const env = { ...preview };
  assert.equal(initializePreviewEnvironment(env), origin);
  for (const key of ["NEXTAUTH_URL", "AUTH_URL", "NEXTAUTH_URL_INTERNAL", "NEXT_PUBLIC_APP_URL"]) assert.equal(env[key], origin);
});
test("production configuration is unchanged", () => {
  const env = { VERCEL_ENV: "production", NEXTAUTH_URL: "https://fixernation.org", DATABASE_URL: "untouched" };
  const original = { ...env };
  assert.equal(initializePreviewEnvironment(env), undefined);
  assert.deepEqual(env, original);
});
test("refuses unintended host, scheme, path, credential, spoofed suffix or branch", () => {
  for (const bad of ["https://fixernation.org", "https://other-project.vercel.app", "http://" + hostname, origin + "/api", origin + "?foo=1", origin + ".evil.test", "https://user@" + hostname, "https://fixernationorg-johnfshaw-8504s-projects.vercel.app"]) assert.throws(() => approvedPreviewOrigin(bad));
  assert.throws(() => checkPreview({ ...preview, VERCEL_GIT_COMMIT_REF: "main" }));
  assert.throws(() => checkPreview({ ...preview, VERCEL_URL: undefined }));
});
test("refuses wrong DB or override to a public site", () => {
  assert.throws(() => checkPreview({ ...preview, DATABASE_URL: url.replace(TEST_HOST, "prod.neon.tech") }));
  for (const name of ["AUTH_URL", "NEXTAUTH_URL", "NEXTAUTH_URL_INTERNAL", "NEXT_PUBLIC_APP_URL"]) assert.throws(() => checkPreview({ ...preview, [name]: "https://fixernation.org" }));
});
test("Stripe is optional, but any supplied keys must be test-only", () => {
  assert.equal(checkPreview(preview), origin);
  assert.equal(checkPreview({ ...preview, STRIPE_SECRET_KEY: "sk_test_fake", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_fake" }), origin);
  for (const key of ["sk_live_fake", "rk_live_fake", "", "invalid"]) assert.throws(() => assertTestStripeKey(key));
  assert.throws(() => checkPreview({ ...preview, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_fake" }));
});
test("e2e requires explicit generated host, isolated DB, and synthetic users", () => {
  const env = { PLAYWRIGHT_BASE_URL: origin, TEST_DATABASE_URL: url, TEST_MEMBER_EMAIL: "member@fixernation-preview.test" };
  assert.equal(assertE2ETarget(env), origin);
  assert.throws(() => assertE2ETarget({ ...env, PLAYWRIGHT_BASE_URL: undefined }));
  assert.throws(() => assertE2ETarget({ ...env, PLAYWRIGHT_BASE_URL: "https://fixernation.org" }));
  assert.throws(() => assertE2ETarget({ ...env, TEST_DATABASE_URL: "postgres://production" }));
  assert.throws(() => assertE2ETarget({ ...env, TEST_MEMBER_EMAIL: "qa-member@fixernation.org" }));
  assert.throws(() => assertE2ETarget({ ...env, STRIPE_SECRET_KEY: "sk_live_fake" }));
  assert.throws(() => assertE2ETarget({ ...env, VERCEL_ENV: "production" }));
});
