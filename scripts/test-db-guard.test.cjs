"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  TEST_HOST, TEST_POOL_HOST, testDatabaseUrls, assertPreviewDatabase,
} = require("./test-db-guard.cjs");
const { prerequisiteStage } = require("./migrate-test-db.cjs");

// These are synthetic placeholders, never real DB credentials.
const url = (host = TEST_POOL_HOST, params = "sslmode=require&channel_binding=require") =>
  "postgresql://neondb_owner:fake-test-password@" + host + "/neondb?" + params;
test("accept only the approved test endpoint and derive the direct migration URL", () => {
  const r = testDatabaseUrls({ DATABASE_URL: url(), VERCEL_ENV: "preview" });
  assert.equal(new URL(r.databaseUrl).hostname, TEST_POOL_HOST);
  assert.equal(new URL(r.directUrl).hostname, TEST_HOST);
});
test("reject unsafe endpoint, database, TLS, parameter and identity combinations", () => {
  for (const unsafe of [
    "", "not-a-url", url("example.com"), url(TEST_POOL_HOST + ".example.com"),
    url().replace("/neondb?", "/other?"), url().replace("neondb_owner", "postgres"),
    url(TEST_POOL_HOST, "sslmode=disable"), url(TEST_POOL_HOST, "sslmode=require&host=example.com"),
    url(TEST_POOL_HOST, "sslmode=require&sslmode=disable"),
    url(TEST_POOL_HOST, "sslmode=require&schema=private"),
    url().replace("fake-test-password", ""),
  ]) assert.throws(() => testDatabaseUrls({ DATABASE_URL: unsafe }));
  assert.throws(() => testDatabaseUrls({ DATABASE_URL: url(), DIRECT_URL: url("example.com") }));
  assert.throws(() => testDatabaseUrls({ DATABASE_URL: url(), DIRECT_URL: url() }));
  assert.throws(() => testDatabaseUrls({ DATABASE_URL: url(), VERCEL_ENV: "production" }));
});
test("block development targeting Production; do not change normal main behavior", () => {
  assert.throws(() => assertPreviewDatabase({ VERCEL_GIT_COMMIT_REF: "development", VERCEL_ENV: "production" }));
  assert.throws(() => assertPreviewDatabase({ VERCEL_ENV: "preview", DATABASE_URL: url("example.com") }));
  assert.doesNotThrow(() => assertPreviewDatabase({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }));
});
test("stage original migration names, not the dependent migration", () => {
  const names = ["0_init", "20260815_sp13_checklist_items", "20260815_sp16_stripe_checkout",
    "20260815_sp5_onboarding_record", "20261220_product_media"];
  assert.deepEqual(prerequisiteStage(names), [
    "0_init", "20260815_sp13_checklist_items", "20260815_sp5_onboarding_record",
  ]);
  assert.throws(() => prerequisiteStage(["0_init"]));
});
