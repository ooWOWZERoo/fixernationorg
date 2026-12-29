// Rehearsal: who can check out before the launch gate is signed (SP-M6a). No database.
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer, loadTs } from "./_market-load.mjs";

const flags = await loadTs("src/lib/market/flags-core.ts");
const r = await loadTs("src/lib/market/rehearsal-core.ts");
const PROD = { vercelEnv: "production", prodUnlock: "1" };
const LOCKED = { vercelEnv: "production" };
const PREVIEW = { vercelEnv: "preview" };
const READY = { "market.enabled": "1", "market.stripeMode": "live", "market.automaticTax": "1" };
const read = (rows, env = PROD) => flags.parseFlagRows(Object.entries(rows).map(([key, value]) => ({ key, value })), env);
const ON = { ...READY, "market.rehearsal": "1" };
const lists = { buyerEmails: ["owner@example.test"], sellerIds: ["s1", "s2"] };
const buyer = { email: "Owner@Example.test", emailVerified: new Date() };

test("the switch is off by default and isn't one of the gated ones", () => {
  assert.equal(read({}).rehearsal, false);
  assert.equal(read({ "market.rehearsal": "yes" }).rehearsal, false);
  assert.equal(read(ON).rehearsal, true);
  assert.ok(flags.FLAG_KEYS.includes("market.rehearsal"));
  assert.equal(flags.needsLaunchGate("market.rehearsal", "1", PROD), false);
  assert.deepEqual([...flags.GATED_FLAGS].sort(), ["market.bookingEnabled", "market.checkoutEnabled", "market.headerLink"]);
});

test("production refuses it for each thing that's missing", () => {
  const ask = (rows, env = PROD, counts = { buyers: 1, sellers: 1 }) => flags.refuseFlagChange("market.rehearsal", "1", read(rows, env), env, undefined, counts);
  assert.equal(ask(READY), null, "nothing signed, and still allowed");
  assert.match(ask({ ...READY, "market.checkoutEnabled": "1" }), /already on/);
  assert.match(ask(READY, LOCKED), /unlocked/);
  assert.match(ask(READY, { vercelEnv: "Production", prodUnlock: "1" }), /unlocked/, "a site we aren't sure about");
  assert.match(ask({ ...READY, "market.enabled": "0" }), /marketplace on/);
  assert.match(ask({ ...READY, "market.stripeMode": "test" }), /live mode/);
  assert.match(ask({ ...READY, "market.automaticTax": "0" }), /automatic tax/);
  assert.match(ask(READY, PROD, { buyers: 0, sellers: 1 }), /buyer/);
  assert.match(ask(READY, PROD, { buyers: 1, sellers: 0 }), /seller/);
  assert.match(flags.refuseFlagChange("market.rehearsal", "1", read(READY), PROD, []), /buyer/, "not asking counts as empty");
  assert.ok(ask(READY, PROD) === null && flags.refuseFlagChange("market.rehearsal", "maybe", read(READY), PROD));
  assert.equal(flags.refuseFlagChange("market.rehearsal", "0", read({}, LOCKED), LOCKED), null, "off always works");
  for (const env of [PREVIEW, {}]) assert.equal(flags.refuseFlagChange("market.rehearsal", "1", read({}, env), env), null, "free elsewhere");
});

test("it stops working when something it needs is switched off later, or checkout opens", () => {
  const at = (rows, env = PROD) => [flags.rehearsalState(read(rows, env), env), flags.isRehearsalActiveFor(read(rows, env), env)];
  assert.deepEqual(at(READY), ["off", false]);
  assert.deepEqual(at(ON), ["active", true]);
  assert.deepEqual(at({ ...ON, "market.checkoutEnabled": "1" }), ["unused", false]);
  for (const change of [{ "market.enabled": "0" }, { "market.stripeMode": "test" }, { "market.automaticTax": "0" }]) assert.deepEqual(at({ ...ON, ...change }), ["blocked", false], JSON.stringify(change));
  assert.deepEqual(at(ON, LOCKED), ["blocked", false]);
  assert.deepEqual(at(ON, { vercelEnv: "Production", prodUnlock: "1" }), ["blocked", false], "a site we aren't sure about");
  assert.deepEqual(at({ "market.enabled": "1", "market.rehearsal": "1" }, PREVIEW), ["active", true]);
  // It never opens checkout itself.
  assert.equal(flags.isCheckoutEnabledFor(read(ON), PROD), false);
});

test("the lists: checked, lowercase, no repeats and five at most", () => {
  const p = r.parseRehearsalList;
  assert.deepEqual(p("buyerEmails", [" A@Example.test ", "a@example.test", "", "b@example.test"]), { ok: true, values: ["a@example.test", "b@example.test"] });
  assert.deepEqual(p("sellerIds", [" cAb1 ", "cAb1", "cab1"]), { ok: true, values: ["cAb1", "cab1"] });
  for (const bad of ["owner", "a b@example.test", "a@b", "a@example.test,b@example.test", "@example.test"]) assert.equal(p("buyerEmails", [bad]).ok, false, bad);
  for (const bad of ["s 1", "s1;", "a@b.co"]) assert.equal(p("sellerIds", [bad]).ok, false, bad);
  const many = (n) => Array.from({ length: n }, (_, i) => "u" + i + "@example.test");
  assert.equal(p("buyerEmails", many(5)).ok, true);
  assert.match(p("buyerEmails", many(6)).problem, /up to 5/);
  assert.equal(p("sellerIds", ["1", "2", "3", "4", "5", "6"]).ok, false);
  assert.deepEqual(r.readRehearsalList("sellerIds", '["a","b"]'), ["a", "b"]);
  for (const bad of [null, "", "a", "{}", "[1]", JSON.stringify(["1", "2", "3", "4", "5", "6"])]) assert.deepEqual(r.readRehearsalList("sellerIds", bad), [], String(bad));
});

test("who gets through", () => {
  const ask = (over = {}, rows = ON, env = PROD) => r.decideCheckout({ flags: read(rows, env), env, lists, buyer, sellerIds: ["s1"], ...over });
  const no = (reason, ...a) => assert.deepEqual(ask(...a), { allowed: false, reason }, reason);
  assert.deepEqual(ask(), { allowed: true, rehearsal: true });
  assert.deepEqual(ask({ sellerIds: ["s1", "s2"] }), { allowed: true, rehearsal: true });
  assert.deepEqual(ask({ sellerIds: undefined }), { allowed: true, rehearsal: true }, "the buyer alone");
  no("seller_not_listed", { sellerIds: ["s1", "s3"] });
  no("seller_not_listed", { sellerIds: ["s3"] });
  no("seller_not_listed", { sellerIds: [] });
  no("buyer_not_listed", { buyer: { ...buyer, email: "other@example.test" } });
  no("email_not_verified", { buyer: { ...buyer, emailVerified: null } });
  no("buyer_missing", { buyer: null });
  no("buyer_not_listed", { lists: { ...lists, buyerEmails: [] } });
  no("seller_not_listed", { lists: { ...lists, sellerIds: [] } });
  no("checkout_closed", {}, READY);
  no("checkout_closed", {}, ON, LOCKED);
  const stranger = { buyer: { email: "other@example.test", emailVerified: null }, sellerIds: ["s3"] };
  assert.deepEqual(ask(stranger, { ...ON, "market.checkoutEnabled": "1" }), { allowed: true, rehearsal: false }, "checkout is open to everyone");
});

test("the admin panel says what's going on, and only a Super Admin can save", () => {
  const { RehearsalPanel } = loadServer("src/components/admin/market/RehearsalPanel.tsx", {});
  const view = { buyers: [{ email: "a@example.test", state: "not_verified" }], sellers: [{ id: "s1", name: "Fence Co", status: "ACTIVE" }] };
  const html = (state, canEdit = true) => renderToStaticMarkup(React.createElement(RehearsalPanel, { initial: view, state, canEdit }));
  assert.match(html("active"), /Rehearsal is on/);
  assert.match(html("unused"), /does nothing while checkout is on/);
  assert.match(html("blocked"), /isn&#x27;t working/);
  assert.match(html("off"), /email isn&#x27;t verified/);
  assert.match(html("off"), /Fence Co: active/);
  assert.equal(html("off", false).match(/<textarea[^>]*disabled/g).length, 2);
  for (const s of ["active", "unused", "blocked", "off"]) assert.doesNotMatch(html(s), /escrow|\u2014|\u2013/i);
});

async function call(route, stubs, body) {
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await loadServer("src/pages/api/" + route + ".ts", stubs).default({ method: "POST", headers: {}, query: {}, socket: {}, body }, res);
  return res;
}

test("the routes refuse a stranger before the checkout code is even asked", async () => {
  const rows = { "market.enabled": "1", "market.bookingEnabled": "1", "market.rehearsal": "1", "market.rehearsal.buyerEmails": '["owner@example.test"]' };
  let person, started = 0;
  const begin = async () => { started += 1; return { url: "https://pay.test/x", orderId: "o1", bookingId: "b1" }; };
  const audits = [];
  const stubs = {
    "@/lib/db": { db: {
      setting: { findMany: async ({ where }) => Object.entries(rows).filter(([k]) => where.key.in.includes(k)).map(([key, value]) => ({ key, value })) },
      user: { findUnique: async () => person }, auditLog: { create: async ({ data }) => void audits.push(data) },
    } },
    "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: "u1" } }) }, "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: true }) },
    "@/lib/market/gateway": { getGateway: async () => ({ kind: "simulated" }) }, "@/lib/market/checkout": { startMarketCheckout: begin }, "@/lib/market/booking-checkout": { startBookingCheckout: begin },
  };
  const terms = { termsDocumentId: "d1", termsBodyHash: "a".repeat(64), agreed: true };
  for (const [route, body] of [
    ["market/checkout/session", { ...terms, items: [{ variantId: "v1", quantity: 1 }], expectedTotalCents: 50 }],
    ["market/checkout/booking", { ...terms, listingId: "l1", startAt: "2027-01-01T10:00:00Z", address: {}, expectedPriceCents: 50, expectedDepositCents: 50 }],
  ]) {
    started = 0;
    person = { id: "u1", email: "stranger@example.test", emailVerified: new Date() };
    assert.deepEqual([(await call(route, stubs, body)).code, started, audits.at(-1).metadata.reason], [403, 0, "buyer_not_listed"], route);
    person = { id: "u1", ...buyer };
    assert.deepEqual([(await call(route, stubs, body)).code, started], [201, 1], route);
  }
});

test("recording a drill is refused for an ordinary admin, by the route and by the code behind it", async () => {
  let recorded = 0;
  const shared = { "@/lib/db": { db: { user: { findMany: async () => [] } } }, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: "a1", adminRole: "ADMIN" } }) } };
  const res = await call("admin/market/drills", { ...shared, "@/lib/market/drills": { listDrillRuns: async () => [], recordDrill: async () => { recorded += 1; } } }, { drill: "D1", result: "FAIL", notes: "It didn't work." });
  assert.deepEqual([res.code, recorded], [403, 0]);
  const { recordDrill } = loadServer("src/lib/market/drills.ts", shared);
  await assert.rejects(recordDrill({ drill: "D1", result: "FAIL", orderRef: null, notes: "x", by: { actor: { id: "a1", adminRole: "ADMIN" }, ip: null } }), /Super Admin/);
});
