"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { testDatabaseUrls, TEST_DB, TEST_ROLE } = require("./test-db-guard.cjs");

const ROOT = path.resolve(__dirname, "..");
const SCHEMA = path.join(ROOT, "prisma", "schema.prisma");
const MIGRATIONS = path.join(ROOT, "prisma", "migrations");
const PREREQUISITE = "20260815_sp5_onboarding_record";
const DEPENDENT = "20260815_sp16_stripe_checkout";

// Older migrations must retain their names and SQL bytes. Prisma orders
// directories lexically, so sp16 would otherwise alter OnboardingRecord
// before sp5 creates it on a clean database. Stage only the preceding
// migrations and sp5, then use the complete, unchanged history.
function prerequisiteStage(names) {
  if (!names.includes(PREREQUISITE) || !names.includes(DEPENDENT)) {
    throw new Error("[test-db] Expected migration history changed; review the bootstrap sequence.");
  }
  return names.filter((name) => name < DEPENDENT || name === PREREQUISITE).sort();
}

function runPrisma(schema, env, args = ["migrate", "deploy"]) {
  const cli = path.join(ROOT, "node_modules", "prisma", "build", "index.js");
  if (!fs.existsSync(cli)) throw new Error("[test-db] Install the repository's locked dependencies first.");
  const result = spawnSync(process.execPath, [cli, ...args, "--schema", schema], {
    cwd: ROOT, env, stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    throw new Error("[test-db] Prisma command failed. Do not reset or resolve migrations without review.");
  }
}

async function main() {
  const urls = testDatabaseUrls();
  const { Client } = require("pg");
  const env = { ...process.env, DATABASE_URL: urls.databaseUrl, DIRECT_URL: urls.directUrl };
  delete env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK;
  const client = new Client({ connectionString: urls.directUrl });
  try {
    await client.connect();
    const { rows: [identity] } = await client.query(
      "select current_database() as db, current_user as role, to_regclass('public._prisma_migrations') as history, (select count(*)::int from pg_catalog.pg_tables where schemaname = 'public') as tables"
    );
    if (identity.db !== TEST_DB || identity.role !== TEST_ROLE) {
      throw new Error("[test-db] Connected database identity does not match the test environment.");
    }
    if (!identity.history && identity.tables !== 0) {
      throw new Error("[test-db] Existing schema has no Prisma history. Stop and investigate.");
    }
    let applied = new Set();
    if (identity.history) {
      const { rows } = await client.query('SELECT migration_name, finished_at, rolled_back_at FROM public."_prisma_migrations"');
      if (rows.some(row => !row.finished_at && !row.rolled_back_at)) {
        throw new Error("[test-db] An unfinished migration exists. Stop and investigate.");
      }
      applied = new Set(rows.filter(row => row.finished_at && !row.rolled_back_at).map(row => row.migration_name));
    }
    if (applied.has(DEPENDENT) && !applied.has(PREREQUISITE)) {
      throw new Error("[test-db] Inconsistent historical migration prerequisite.");
    }
    if (!applied.has(PREREQUISITE)) {
      // Keep the original bytes and directory names; Prisma writes and
      // checks its own migration ledger. Never manufacture history.
      const names = fs.readdirSync(MIGRATIONS, { withFileTypes: true })
        .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
      const selected = prerequisiteStage(names);
      let stage = fs.mkdtempSync(path.join(os.tmpdir(), "fno-test-migrations-"));
      try {
        fs.copyFileSync(SCHEMA, path.join(stage, "schema.prisma"));
        fs.mkdirSync(path.join(stage, "migrations"));
        const lock = path.join(MIGRATIONS, "migration_lock.toml");
        if (fs.existsSync(lock)) fs.copyFileSync(lock, path.join(stage, "migrations", "migration_lock.toml"));
        for (const name of selected) {
          fs.cpSync(path.join(MIGRATIONS, name), path.join(stage, "migrations", name), { recursive: true });
        }
        console.log("[test-db] Applying the verified onboarding prerequisite stage.");
        runPrisma(path.join(stage, "schema.prisma"), env);
      } finally {
        fs.rmSync(stage, { recursive: true, force: true });
      }
    }
    console.log("[test-db] Applying remaining original migrations.");
    runPrisma(SCHEMA, env);
    runPrisma(SCHEMA, env, ["migrate", "status"]);
    console.log("[test-db] Prisma migration status is current.");
  } finally {
    await client.end();
  }
}
module.exports = { prerequisiteStage };
if (require.main === module) main().catch((error) => {
  // Avoid printing connection strings or credential-bearing error objects.
  console.error("[test-db] Bootstrap stopped. Inspect Prisma output and the test migration ledger.");
  if (error && typeof error.message === "string" && error.message.startsWith("[test-db]")) console.error(error.message);
  process.exitCode = 1;
});
