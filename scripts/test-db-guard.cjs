"use strict";

// This allow-list identifies the separately provisioned FNO test project,
// not the production project and not a branch of the production database.
const TEST_HOST = "ep-cold-star-bnckvvdh.c-10.us-east-2.aws.neon.tech";
const TEST_POOL_HOST = "ep-cold-star-bnckvvdh-pooler.c-10.us-east-2.aws.neon.tech";
const TEST_DB = "neondb";
const TEST_ROLE = "neondb_owner";
const ALLOWED_PARAMS = new Set([
  "sslmode", "channel_binding", "connect_timeout", "pool_timeout",
  "connection_limit", "pgbouncer", "schema", "application_name",
  "statement_cache_size", "socket_timeout",
]);

function validateTestUrl(value) {
  let url;
  try { url = new URL(value || ""); } catch {
    throw new Error("[test-db] A valid DATABASE_URL is required.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) ||
      ![TEST_HOST, TEST_POOL_HOST].includes(url.hostname) ||
      (url.port && url.port !== "5432") ||
      url.pathname !== "/" + TEST_DB || url.username !== TEST_ROLE ||
      !url.password || url.hash) {
    throw new Error("[test-db] Refusing to connect: URL is not the dedicated Fixer Nation test endpoint.");
  }
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_PARAMS.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new Error("[test-db] Refusing unrecognized or duplicate connection parameters.");
    }
  }
  if (!["require", "verify-ca", "verify-full"].includes(url.searchParams.get("sslmode")) ||
      (url.searchParams.has("schema") && url.searchParams.get("schema") !== "public")) {
    throw new Error("[test-db] TLS and the public test schema are required.");
  }
  return url;
}

function testDatabaseUrls(env = process.env) {
  if (env.VERCEL_ENV === "production") {
    throw new Error("[test-db] Refusing to run test operations in a Production deployment.");
  }
  const pooled = validateTestUrl(env.DATABASE_URL);
  if (env.DIRECT_URL) {
    // Do not silently accept an inherited production direct URL.
    const supplied = validateTestUrl(env.DIRECT_URL);
    if (supplied.hostname !== TEST_HOST) {
      throw new Error("[test-db] DIRECT_URL must use the unpooled test endpoint.");
    }
  }
  const direct = new URL(pooled);
  direct.hostname = TEST_HOST;
  for (const key of ["pgbouncer", "connection_limit", "pool_timeout"]) {
    direct.searchParams.delete(key);
  }
  return { databaseUrl: pooled.toString(), directUrl: direct.toString() };
}

function assertPreviewDatabase(env = process.env) {
  if (env.VERCEL_GIT_COMMIT_REF === "development" && env.VERCEL_ENV === "production") {
    throw new Error("[test-db] The development branch must not be deployed to Production.");
  }
  if (env.VERCEL_ENV === "preview") testDatabaseUrls(env);
}

module.exports = { TEST_HOST, TEST_POOL_HOST, TEST_DB, TEST_ROLE, testDatabaseUrls, assertPreviewDatabase };
if (require.main === module) {
  try {
    testDatabaseUrls();
    process.stdout.write("[test-db] Dedicated test database endpoint verified.\n");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
