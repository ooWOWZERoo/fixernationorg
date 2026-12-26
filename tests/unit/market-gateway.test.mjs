import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const guards = await loadTs("src/lib/market/gateway/guards.ts");
const errors = await loadTs("src/lib/market/errors.ts");
const { createSimulatedGateway, SIM_KEY_PREFIX } = await loadTs("src/lib/market/gateway/simulated-core.ts");
const { scrubMetadata, maskText, maskReference, REDACTED } = await loadTs("src/lib/market/scrub.ts");
const { selectGatewayKind } = guards;

const PREVIEW = { vercelEnv: "preview", gitBranch: "development", stripeKey: "sk_test_abcdefghijkl", stripeMode: "simulated" };

test("simulated is selected only on the development Preview in simulated mode with a test key", () => {
  assert.equal(selectGatewayKind(PREVIEW), "simulated");
  assert.equal(selectGatewayKind({ ...PREVIEW, stripeKey: undefined }), "simulated");
  assert.equal(selectGatewayKind({ ...PREVIEW, stripeKey: "rk_test_abcdefghijkl" }), "simulated");
});

test("simulated is impossible in production, on other branches, or with a live or odd key", () => {
  const forbidden = (over) => assert.throws(() => selectGatewayKind({ ...PREVIEW, ...over }), errors.SimulatedGatewayForbiddenError);
  forbidden({ vercelEnv: "production" });
  forbidden({ vercelEnv: "production", gitBranch: "main", stripeKey: "sk_live_abcdefghijkl" });
  forbidden({ vercelEnv: undefined });
  forbidden({ vercelEnv: "development" });
  forbidden({ gitBranch: "main" });
  forbidden({ gitBranch: "feat/fixer-market" });
  forbidden({ gitBranch: undefined });
  forbidden({ stripeKey: "sk_live_abcdefghijkl" });
  forbidden({ stripeKey: "rk_live_abcdefghijkl" });
  forbidden({ stripeKey: "something-else" });
});

const TEST_KEY = "sk_test_abcdefghijkl";
const LIVE_KEY = "sk_live_abcdefghijkl";
const refusedKey = (env, pattern) =>
  assert.throws(() => selectGatewayKind(env), (e) => e instanceof errors.StripeKeyModeError && pattern.test(e.message) && !e.message.includes("abcdefghijkl"));

test("test mode uses real Stripe only with a test key", () => {
  for (const env of [PREVIEW, { vercelEnv: "production", gitBranch: "main", stripeKey: TEST_KEY }]) {
    for (const stripeMode of ["test", undefined]) {
      assert.equal(selectGatewayKind({ ...env, stripeMode }), "live");
      refusedKey({ ...env, stripeMode, stripeKey: LIVE_KEY }, /live key/);
      refusedKey({ ...env, stripeMode, stripeKey: "rk_live_abcdefghijkl" }, /live key/);
      refusedKey({ ...env, stripeMode, stripeKey: "abcdefghijkl" }, /no Stripe test key/);
      refusedKey({ ...env, stripeMode, stripeKey: undefined }, /no Stripe test key/);
    }
  }
});

test("live mode needs the unlocked production site and a live key", () => {
  const live = { vercelEnv: "production", gitBranch: "main", stripeKey: LIVE_KEY, stripeMode: "live", prodUnlock: "1" };
  assert.equal(selectGatewayKind(live), "live");
  for (const stripeKey of [TEST_KEY, "abcdefghijkl", undefined]) refusedKey({ ...live, stripeKey }, /isn't a live key/);
  for (const over of [{ prodUnlock: undefined }, { prodUnlock: "0" }, { vercelEnv: "preview" }, { vercelEnv: undefined }]) refusedKey({ ...live, ...over }, /unlocked production/);
});

test("stripe key mode never exposes the key", () => {
  assert.equal(guards.stripeKeyMode(undefined), "missing");
  assert.equal(guards.stripeKeyMode("sk_test_abc"), "test");
  assert.equal(guards.stripeKeyMode("sk_live_abc"), "live");
  assert.equal(guards.stripeKeyMode("pk_test_abc"), "unrecognized");
});

test("simulated and real ids cannot mix", () => {
  assert.equal(guards.isSimId("acct_sim_0a1b2c"), true);
  assert.equal(guards.isSimId("acct_1Abc"), false);
  assert.doesNotThrow(() => guards.assertLiveIds(["acct_1Abc", null, undefined]));
  assert.throws(() => guards.assertLiveIds(["acct_1Abc", "tr_sim_00ff"]), errors.GatewayIdMismatchError);
  assert.doesNotThrow(() => guards.assertSimIds(["tr_sim_00ff", undefined]));
  assert.throws(() => guards.assertSimIds(["tr_1Abc"]), errors.GatewayIdMismatchError);
});

test("idempotency keys must look like mkt-kind-id[-n]", () => {
  for (const ok of ["mkt-transfer-clx123abc", "mkt-transfer-clx123abc-2", "mkt-refund-ord_9"]) assert.equal(guards.assertIdempotencyKey(ok), ok);
  for (const bad of ["", "transfer-1", "mkt-transfer", "mkt-Transfer-1", "mkt-transfer- 1", "x".repeat(300)]) assert.throws(() => guards.assertIdempotencyKey(bad), errors.IdempotencyKeyError, bad);
});

test("Connect-not-enabled Stripe errors map to a typed error", () => {
  assert.equal(guards.isConnectNotEnabled({ message: "You can only create new accounts if you've signed up for Connect, which you can do at https://dashboard.stripe.com/connect." }), true);
  assert.equal(guards.isConnectNotEnabled({ code: "resource_missing", message: "Connect has not been set up" }), true);
  assert.equal(guards.isConnectNotEnabled({ code: "resource_missing", message: "No such account: 'acct_1'" }), false);
  assert.equal(guards.isConnectNotEnabled(null), false);
  assert.ok(guards.toConnectError({ message: "signed up for Connect" }) instanceof errors.ConnectNotEnabledError);
  const other = new Error("boom");
  assert.equal(guards.toConnectError(other), other);
  assert.equal(new errors.ConnectNotEnabledError().code, "connect_not_enabled");
});

function memoryStore() {
  const map = new Map();
  return {
    map,
    async get(k) { return map.get(k) ?? null; },
    async set(k, v) { map.set(k, v); },
    async list(prefix) { return [...map.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v); },
  };
}

test("simulated gateway: deterministic ids, state held in the store, replays return the same objects", async () => {
  const events = [];
  const audit = async (action, meta) => { events.push(action); assert.ok(action.startsWith("market.simulated.")); void meta; };
  const store = memoryStore();
  const gw = createSimulatedGateway(store, audit);
  assert.equal(gw.kind, "simulated");

  const acct = await gw.createConnectAccount({ sellerId: "s1", idempotencyKey: "mkt-account-s1" });
  assert.match(acct.id, /^acct_sim_[0-9a-f]{24}$/);
  assert.equal((await gw.createConnectAccount({ sellerId: "s1", idempotencyKey: "mkt-account-s1" })).id, acct.id);
  assert.ok(store.map.has(SIM_KEY_PREFIX + acct.id));

  // A second gateway over the same store (a different server instance) sees the same account.
  const gw2 = createSimulatedGateway(store, audit);
  assert.equal((await gw2.retrieveAccount(acct.id)).id, acct.id);
  // The same key on an empty store gives the same id.
  const fresh = await createSimulatedGateway(memoryStore(), audit).createConnectAccount({ sellerId: "s1", idempotencyKey: "mkt-account-s1" });
  assert.equal(fresh.id, acct.id);

  // Transfers need an onboarded account.
  await assert.rejects(gw.createTransfer({ amountCents: 500, destinationAccountId: acct.id, idempotencyKey: "mkt-transfer-a1" }), /cannot receive transfers/);
  await gw.createAccountLink({ accountId: acct.id, refreshUrl: "https://x.test/r", returnUrl: "https://x.test/ok", idempotencyKey: "mkt-link-s1" });
  assert.equal((await gw.retrieveAccount(acct.id)).transfersActive, true);

  const tr = await gw.createTransfer({ amountCents: 500, destinationAccountId: acct.id, idempotencyKey: "mkt-transfer-a1" });
  assert.match(tr.id, /^tr_sim_[0-9a-f]{24}$/);
  assert.equal((await gw.createTransfer({ amountCents: 500, destinationAccountId: acct.id, idempotencyKey: "mkt-transfer-a1" })).id, tr.id);

  const rev = await gw.createTransferReversal({ transferId: tr.id, amountCents: 200, idempotencyKey: "mkt-reversal-a1" });
  assert.match(rev.id, /^trr_sim_/);
  await assert.rejects(gw.createTransferReversal({ transferId: tr.id, amountCents: 301, idempotencyKey: "mkt-reversal-a2" }), /more than the transfer/);

  const refund = await gw.createRefund({ paymentIntentId: "pi_sim_abc123", amountCents: 700, idempotencyKey: "mkt-refund-a1" });
  assert.match(refund.id, /^re_sim_/);

  const txns = await gw.listBalanceTransactions({});
  assert.equal(txns.data.length, 3);
  assert.deepEqual((await gw.listBalanceTransactions({ sourceId: tr.id })).data.map((t) => t.amountCents), [-500]);
  assert.ok(events.includes("market.simulated.transfer.created"));
  await assert.rejects(gw.retrieveCheckoutSession("cs_sim_nothere"), errors.SimulatedNotFoundError);
});

test("simulated gateway refuses real Stripe ids and bad input", async () => {
  const gw = createSimulatedGateway(memoryStore(), async () => {});
  await assert.rejects(gw.retrieveAccount("acct_1RealStripeId"), errors.GatewayIdMismatchError);
  await assert.rejects(gw.createTransfer({ amountCents: 100, destinationAccountId: "acct_1RealStripeId", idempotencyKey: "mkt-transfer-x1" }), errors.GatewayIdMismatchError);
  await assert.rejects(gw.createRefund({ paymentIntentId: "pi_3Real", amountCents: 100, idempotencyKey: "mkt-refund-x1" }), errors.GatewayIdMismatchError);
  await assert.rejects(gw.createConnectAccount({ sellerId: "s", idempotencyKey: "no-prefix" }), errors.IdempotencyKeyError);
  await assert.rejects(gw.createRefund({ paymentIntentId: "pi_sim_ab", amountCents: 0, idempotencyKey: "mkt-refund-x2" }), /above zero/);
});

test("audit metadata is scrubbed of personal details and secrets", () => {
  const out = scrubMetadata({
    sellerId: "cl123",
    count: 3,
    email: "a@b.com",
    customerEmail: "a@b.com",
    note: "contact a@b.com please",
    shippingAddress: { line1: "1 Main St" },
    accessToken: "abc",
    key: "market.enabled",
    capacity: 5,
    ip: "1.2.3.4",
    nested: { webhook: "whsec_abcdefghijkl1234", ok: true },
    stripeAccountId: "acct_sim_ab",
  });
  assert.equal(out.sellerId, "cl123");
  assert.equal(out.count, 3);
  assert.equal(out.key, "market.enabled");
  assert.equal(out.capacity, 5);
  assert.equal(out.stripeAccountId, "acct_sim_ab");
  for (const k of ["email", "customerEmail", "shippingAddress", "accessToken", "ip"]) assert.equal(out[k], REDACTED, k);
  assert.equal(out.note, REDACTED);
  assert.equal(out.nested.webhook, REDACTED);
  assert.equal(out.nested.ok, true);
});

test("names, postcodes, phones and addresses are scrubbed however the key is written", () => {
  for (const k of ["name", "Name", "firstname", "firstName", "first_name", "FIRST-NAME", "lastname", "last name", "displayName", "zip", "ZIP", "zipcode", "zipCode", "zip_code", "phone", "phoneNumber", "phonenumber", "phone.number", "address", "Address", "home_address"]) {
    assert.equal(scrubMetadata({ [k]: "x" })[k], REDACTED, k);
  }
  const kept = { filename: "a.txt", renamed: true, zipped: 1, fields: ["displayName"], scope: "SELLER" };
  assert.deepEqual(scrubMetadata(kept), kept);
});

test("maskText blanks only the email or secret", () => {
  assert.equal(maskText("Told a@b.com and c@d.org, key sk_live_abcdefghijkl1 leaked"), "Told [redacted] and [redacted] key [redacted] leaked");
  assert.equal(maskText("Late orders"), "Late orders");
});

test("maskText blanks phone numbers and street addresses, and leaves the reason readable", () => {
  for (const [text, want] of [
    ["Call 717-555-0142 first", "Call [redacted] first"],
    ["Call (717) 555-0142 first", "Call [redacted] first"],
    ["Call 7175550142, or +44 20 7946 0958", "Call [redacted], or [redacted]"],
    ["Call 1-717-555-0142 or 555-0142.", "Call [redacted] or [redacted]."],
    ["Left at 12 Hidden Lane by mistake", "Left at [redacted] by mistake"],
    ["Left at 12 hidden ln, apt 4B, by mistake", "Left at [redacted], by mistake"],
    ["Sent to 1450 N. Martin Luther King Blvd., Carlisle, PA 17013 instead", "Sent to [redacted] instead"],
    ["Sent to 742 5th Ave instead", "Sent to [redacted] instead"],
    ["Sent to P.O. Box 123 instead", "Sent to [redacted] instead"],
  ]) assert.equal(maskText(text), want);
  for (const text of [
    "Waited 5 days on the way", "Refunded 2 of the 3 items on 2026-12-25 at 10:30", "Tracking 1Z999AA10123456784 and 9400111899223100001234", "Stripe says re_3PabcD1234567890 and ch_1234567890", "$1,250.00 of $2,000.00", "Order clx1234567890abcdefgh", "Paid 5500 cents, 190 owed",
  ]) assert.equal(maskText(text), text);
  assert.equal(maskText("x".repeat(900)).length, 500);
});

test("a payment reference keeps its long numbers", () => {
  assert.equal(maskReference("Transfer 7175550142 to a@b.com"), "Transfer 7175550142 to [redacted]");
});
