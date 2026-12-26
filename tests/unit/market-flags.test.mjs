import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { loadServer } from "./_market-load.mjs";
const code = ts.transpileModule(fs.readFileSync(new URL("../../src/lib/market/flags-core.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const { parseFlagRows, isMarketEnabledFor, isCheckoutEnabledFor, isBookingEnabledFor, refuseFlagChange, createCachedLoader, isLiveModeAllowed, isMarketSettingKey } = m;

const row = (key, value) => ({ key, value });
const ALL_ON = [row("market.enabled", "1"), row("market.automaticTax", "1"), row("market.checkoutEnabled", "1"), row("market.bookingEnabled", "1")];

test("everything is off by default, in every environment", () => {
  for (const vercelEnv of [undefined, null, "preview", "production", "development"]) {
    const env = { vercelEnv };
    const flags = parseFlagRows([], env);
    assert.equal(isMarketEnabledFor(flags, env), false);
    assert.equal(isCheckoutEnabledFor(flags, env), false);
    assert.equal(isBookingEnabledFor(flags, env), false);
    assert.equal(flags.automaticTax, false);
  }
});

test("only the exact value 1 turns a flag on", () => {
  for (const bad of ["true", "yes", "0", "", " 1", "on"]) {
    const env = { vercelEnv: "preview" };
    assert.equal(isMarketEnabledFor(parseFlagRows([row("market.enabled", bad)], env), env), false, bad);
  }
  const env = { vercelEnv: "preview" };
  assert.equal(isMarketEnabledFor(parseFlagRows([row("market.enabled", "1")], env), env), true);
});

test("production needs the unlock variable as well as the row", () => {
  const rows = [row("market.enabled", "1")];
  for (const prodUnlock of [undefined, null, "", "0", "true", "yes"]) {
    const env = { vercelEnv: "production", prodUnlock };
    assert.equal(isMarketEnabledFor(parseFlagRows(rows, env), env), false, String(prodUnlock));
  }
  const env = { vercelEnv: "production", prodUnlock: "1" };
  assert.equal(isMarketEnabledFor(parseFlagRows(rows, env), env), true);
  // The unlock alone, with no row, still exposes nothing.
  assert.equal(isMarketEnabledFor(parseFlagRows([], env), env), false);
  // Other environments do not need the unlock.
  const preview = { vercelEnv: "preview" };
  assert.equal(isMarketEnabledFor(parseFlagRows(rows, preview), preview), true);
});

test("production refuses checkout unless automatic tax is on", () => {
  const env = { vercelEnv: "production", prodUnlock: "1" };
  const noTax = parseFlagRows(ALL_ON.filter((r) => r.key !== "market.automaticTax"), env);
  assert.equal(isCheckoutEnabledFor(noTax, env), false);
  assert.equal(isCheckoutEnabledFor(parseFlagRows(ALL_ON, env), env), true);
  const preview = { vercelEnv: "preview" };
  assert.equal(isCheckoutEnabledFor(parseFlagRows(ALL_ON.filter((r) => r.key !== "market.automaticTax"), preview), preview), true);
});

test("checkout and booking need the master switch", () => {
  const env = { vercelEnv: "preview" };
  const flags = parseFlagRows(ALL_ON.filter((r) => r.key !== "market.enabled"), env);
  assert.equal(isCheckoutEnabledFor(flags, env), false);
  assert.equal(isBookingEnabledFor(flags, env), false);
});

test("stripe mode defaults to simulated only in Preview", () => {
  assert.equal(parseFlagRows([], { vercelEnv: "preview" }).stripeMode, "simulated");
  assert.equal(parseFlagRows([], { vercelEnv: "production" }).stripeMode, "test");
  assert.equal(parseFlagRows([], { vercelEnv: null }).stripeMode, "test");
  assert.equal(parseFlagRows([row("market.stripeMode", "test")], { vercelEnv: "preview" }).stripeMode, "test");
  assert.equal(parseFlagRows([row("market.stripeMode", "bogus")], { vercelEnv: "preview" }).stripeMode, "simulated");
});

test("a site that can't say what it is counts as production, and both locks stay shut", () => {
  const rows = [...ALL_ON, row("market.headerLink", "1")];
  for (const vercelEnv of [undefined, null, "", "Production", "production ", " production", "PRODUCTION", "Preview", "preview ", "Development", "staging"]) {
    const env = { vercelEnv, onVercel: true };
    const flags = parseFlagRows(rows, env);
    const at = JSON.stringify(vercelEnv);
    assert.equal(m.isProduction(env), true, at);
    assert.equal(m.environmentName(env), "production", at);
    for (const open of [m.isProductionUnlocked(env), isMarketEnabledFor(flags, env), isCheckoutEnabledFor(flags, env), isBookingEnabledFor(flags, env), m.isHeaderLinkFor(flags, env)]) assert.equal(open, false, at);
    for (const key of m.GATED_FLAGS) assert.match(refuseFlagChange(key, "1", flags, env, [2]) ?? "", /Still missing: 2/, at + key);
    // Being unsure never lets live money through, with or without the unlock.
    assert.equal(isLiveModeAllowed({ ...env, prodUnlock: "1" }), false, at);
  }
  for (const vercelEnv of ["preview", "development"]) assert.deepEqual([m.isProduction({ vercelEnv, onVercel: true }), m.environmentName({ vercelEnv, onVercel: true })], [false, vercelEnv]);
  // Off Vercel there's no name at all, as on a laptop. A name that's there but wrong is still not trusted.
  for (const vercelEnv of [undefined, null, ""]) assert.deepEqual([m.isProduction({ vercelEnv, onVercel: false }), m.environmentName({ vercelEnv })], [false, "local"]);
  assert.equal(m.isProduction({ vercelEnv: "Production", onVercel: false }), true);
});

test("the site is read from VERCEL and VERCEL_ENV", () => {
  const saved = [process.env.VERCEL, process.env.VERCEL_ENV];
  const put = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  const { marketEnv } = loadServer("src/lib/market/flags.ts", { "@/lib/db": { db: {} } });
  const at = (vercel, env) => { put("VERCEL", vercel); put("VERCEL_ENV", env); return m.isProduction(marketEnv()); };
  try {
    assert.deepEqual([at("1", undefined), at("1", "Production"), at("1", "production "), at("1", "production"), at("1", "preview"), at("1", "development"), at(undefined, undefined)], [true, true, true, true, false, false, false]);
  } finally { put("VERCEL", saved[0]); put("VERCEL_ENV", saved[1]); }
});

test("flag changes are validated and production refusals apply", () => {
  const prod = { vercelEnv: "production" };
  const noTax = parseFlagRows([], prod);
  assert.match(refuseFlagChange("market.checkoutEnabled", "1", noTax, prod), /automatic tax/);
  assert.equal(refuseFlagChange("market.checkoutEnabled", "0", noTax, prod), null);
  assert.equal(refuseFlagChange("market.checkoutEnabled", "1", parseFlagRows([row("market.automaticTax", "1")], prod), prod, []), null);
  assert.match(refuseFlagChange("market.stripeMode", "simulated", noTax, prod), /production/);
  assert.equal(refuseFlagChange("market.stripeMode", "simulated", noTax, { vercelEnv: "preview" }), null);
  assert.ok(refuseFlagChange("market.stripeMode", "live", noTax, prod));
  assert.ok(refuseFlagChange("market.enabled", "yes", noTax, prod));
  assert.equal(refuseFlagChange("market.enabled", "1", noTax, prod), null);
});

test("live mode needs production and the unlock", () => {
  const flags = parseFlagRows([], {});
  for (const env of [{}, { vercelEnv: "preview" }, { vercelEnv: "preview", prodUnlock: "1" }, { prodUnlock: "1" }, { vercelEnv: "production" }, { vercelEnv: "production", prodUnlock: "true" }]) {
    assert.equal(isLiveModeAllowed(env), false);
    assert.match(refuseFlagChange("market.stripeMode", "live", flags, env), /unlocked/, JSON.stringify(env));
  }
  const unlocked = { vercelEnv: "production", prodUnlock: "1" };
  assert.equal(refuseFlagChange("market.stripeMode", "live", flags, unlocked), null);
  assert.equal(parseFlagRows([row("market.stripeMode", "live")], unlocked).stripeMode, "live");
  assert.ok(refuseFlagChange("market.stripeMode", "LIVE", flags, unlocked));
});

test("every market key is recognised, whatever its case or padding", () => {
  for (const key of ["market.enabled", "market.sim.acct_sim_1", " market.enabled", "Market.Enabled"]) assert.equal(isMarketSettingKey(key), true, key);
  for (const key of ["marketing.enabled", "site.market.enabled", "market"]) assert.equal(isMarketSettingKey(key), false, key);
});

test("the flag cache lasts 30 seconds and can be cleared", async () => {
  let calls = 0;
  let clock = 1000;
  const cache = createCachedLoader(async () => ++calls, 30_000, () => clock);
  assert.equal(await cache.get(), 1);
  clock += 29_999;
  assert.equal(await cache.get(), 1);
  clock += 1;
  assert.equal(await cache.get(), 2);
  cache.clear();
  assert.equal(await cache.get(), 3);
  assert.equal(m.FLAG_CACHE_TTL_MS, 30_000);
});
