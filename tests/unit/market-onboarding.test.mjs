import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const o = await loadTs("src/lib/market/onboarding.ts");
const errors = await loadTs("src/lib/market/errors.ts");
const { connectProblem, errorKind } = await loadTs("src/lib/market/connect-errors.ts");
const { idempotencyKeyFor, assertIdempotencyKey } = await loadTs("src/lib/market/gateway/guards.ts");
const { createLiveGateway } = await loadLive();
const { describeAudit } = await loadTs("src/lib/market/audit-text.ts");

// live.ts imports "@/lib/stripe" for its default client, which the loader can't follow, so stub that one import.
async function loadLive() {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const ts = (await import("typescript")).default;
  const src = fs.readFileSync(new URL("../../src/lib/market/gateway/live.ts", import.meta.url), "utf8")
    .replace(/import \{ getStripe \} from "@\/lib\/stripe";/, "const getStripe = () => { throw new Error('no client'); };")
    .replace(/import \{ assertIdempotencyKey, assertLiveIds, toConnectError \} from "\.\/guards";/, "const { assertIdempotencyKey, assertLiveIds, toConnectError } = globalThis.__marketGuards;");
  globalThis.__marketGuards = await loadTs("src/lib/market/gateway/guards.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "market-live-"));
  const file = path.join(dir, "live.mjs");
  fs.writeFileSync(file, ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText);
  try { return await import("file://" + file); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const base = { stripeAccountId: "acct_1", stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: [], stripeSyncedAt: null, stripeSimulated: false };

test("connect state follows what Stripe last said", () => {
  const state = (over) => o.connectView({ ...base, ...over }).state;
  assert.equal(state({}), "ready");
  assert.equal(state({ stripeAccountId: null }), "not_started");
  assert.equal(state({ stripeDetailsSubmitted: false, stripeTransfersActive: false }), "details_needed");
  assert.equal(state({ stripeTransfersActive: false, stripeRequirementsDue: ["external_account"] }), "details_needed");
  assert.equal(state({ stripeTransfersActive: false }), "in_review");
  assert.equal(state({ stripeDetailsSubmitted: false }), "details_needed");
});

test("the seller view carries the simulated flag but no account id or raw Stripe codes", () => {
  const v = o.connectView({ ...base, stripeAccountId: "acct_sim_ab", stripeSimulated: true, stripeRequirementsDue: ["individual.verification.document", "company.verification.document", "zzz.unknown"] });
  assert.equal(v.simulated, true);
  assert.deepEqual(v.needs, ["An identity or business document", "More details about you or the business"]);
  assert.doesNotMatch(JSON.stringify(v), /acct_|individual\.|zzz/);
  assert.deepEqual(o.requirementLabels(null), []);
  assert.deepEqual(o.requirementLabels({ a: 1 }), []);
});

test("only the published version counts as signed", () => {
  assert.equal(o.agreementState(null, null), "none_published");
  assert.equal(o.agreementState(1, null), "none_published");
  assert.equal(o.agreementState(null, 1), "to_sign");
  assert.equal(o.agreementState(1, 1), "signed");
  assert.equal(o.agreementState(1, 2), "new_version");
});

test("ready to list needs all three", () => {
  const ok = { status: "ACTIVE", agreement: "signed", connect: "ready" };
  assert.equal(o.readyToList(ok), true);
  for (const over of [{ status: "DRAFT" }, { status: "SUSPENDED" }, { agreement: "new_version" }, { connect: "in_review" }]) assert.equal(o.readyToList({ ...ok, ...over }), false);
});

test("Stripe problems become plain messages and raw errors never leak", () => {
  assert.deepEqual([connectProblem(new errors.StripeKeyModeError("details")).status, connectProblem(new errors.StripeKeyModeError("details")).message.includes("details")], [503, false]);
  const off = connectProblem(new errors.ConnectNotEnabledError());
  assert.equal(off.code, "connect_not_enabled");
  assert.match(off.message, /^Stripe Connect is not turned on for this account yet/);
  assert.equal(connectProblem(new errors.MarketRuleError("x", "Plain words.", 403)).message, "Plain words.");
  const raw = Object.assign(new Error("Invalid API Key provided: sk_test_abcdefgh"), { type: "StripeAuthenticationError", code: "api_key" });
  for (const err of [raw, new errors.SimulatedGatewayForbiddenError("why"), null, "text"]) {
    const p = connectProblem(err);
    assert.equal(p.status, 502);
    assert.doesNotMatch(p.message, /sk_test|API Key|why|simulated/i);
  }
  assert.equal(errorKind(raw), "StripeAuthenticationError api_key");
  assert.equal(errorKind(null), "unknown");
});

test("keys can be built from ids that contain hyphens, as the Preview seed's do", () => {
  const key = idempotencyKeyFor("acct", "fno-preview-market-seller1");
  assert.equal(key, "mkt-acct-fno_preview_market_seller1");
  assert.equal(assertIdempotencyKey(key), key);
  assert.equal(idempotencyKeyFor("acctlink", "clx1", 42), "mkt-acctlink-clx1-42");
});

test("live accounts are US Express, ask for transfers and debit negative balances", async () => {
  let sent;
  const gw = createLiveGateway({ accounts: { create: async (params, opts) => { sent = { params, opts }; return { id: "acct_1" }; } } });
  await gw.createConnectAccount({ sellerId: "s1", idempotencyKey: "mkt-acct-s1" });
  assert.equal(sent.params.type, "express");
  assert.equal(sent.params.country, "US");
  assert.equal(sent.params.capabilities.transfers.requested, true);
  assert.equal(sent.params.settings.payouts.debit_negative_balances, true);
  assert.equal(sent.opts.idempotencyKey, "mkt-acct-s1");
});

test("Connect being off is typed on read as well as on create", async () => {
  const fail = async () => { throw new Error("you've signed up for Connect"); };
  const gw = createLiveGateway({ accounts: { create: fail, retrieve: fail } });
  await assert.rejects(gw.retrieveAccount("acct_1"), (e) => e.code === "connect_not_enabled");
  await assert.rejects(gw.createConnectAccount({ sellerId: "s", idempotencyKey: "mkt-acct-s" }), (e) => e.code === "connect_not_enabled");
});

test("the history describes agreement and Stripe events", () => {
  assert.equal(describeAudit("market.agreement.accepted", { version: 2 }).detail, "Version 2");
  assert.equal(describeAudit("market.connect.account_created", { simulated: true }).title, "Simulated Stripe account created");
  assert.equal(describeAudit("market.connect.refreshed", { result: "stripe_unavailable" }).detail, "The check didn't go through");
  assert.equal(describeAudit("market.simulated.onboarding", {}).title, "Simulated Stripe setup completed");
});
