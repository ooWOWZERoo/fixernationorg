// M5 policy store (SP-M5a-1): validators, "unset is never defaulted", snapshots, who may write, and audit.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/policy-core.ts");
const { POLICY_DEFS, POLICY_KEYS, POLICY_GROUPS, parsePolicy, policyKey, policyStates, readPolicy, resolvePolicies, missingPolicyMessage, isPolicySettingKey, formatPolicyValue } = core;

const rowsFor = (entries) => Object.entries(entries).map(([k, value]) => ({ key: policyKey(k), value }));

test("every policy has a group, a recommended value that passes its own validator, and a feature it keeps off", () => {
  assert.ok(POLICY_KEYS.length >= 25);
  for (const key of POLICY_KEYS) {
    const d = POLICY_DEFS[key];
    assert.ok(POLICY_GROUPS.includes(d.group), key);
    assert.equal(parsePolicy(key, d.recommended).ok, true, key + " recommended " + d.recommended);
    assert.ok(d.keepsOff.sprint.startsWith("M5") && d.keepsOff.feature.length > 0, key);
    assert.match(d.decision, /^OD\d+$/, key);
  }
  for (const g of POLICY_GROUPS) assert.ok(POLICY_KEYS.some((k) => POLICY_DEFS[k].group === g), "empty group " + g);
});

test("the recommendations follow the approved rules, not the superseded spec defaults", () => {
  assert.equal(POLICY_DEFS["protection.windowDays"].recommended, "90");
  assert.equal(POLICY_DEFS["cases.sellerResponseHours"].recommended, "48");
  assert.equal(POLICY_DEFS["scorecard.defectTargetBps"].recommended, "100");
  assert.equal(POLICY_DEFS["protection.shortfallPayer"].recommended, "seller_then_platform");
  assert.equal(POLICY_DEFS["disputes.lossBearer"].recommended, "seller_goods_platform_fraud");
  for (const k of ["protection.windowDays", "cases.sellerResponseHours", "scorecard.defectTargetBps", "protection.shortfallPayer", "disputes.lossBearer"]) assert.ok(POLICY_DEFS[k].approvedRule, k);
});

test("whole numbers are checked against their bounds", () => {
  const bounds = { "reserves.newSellerBps": [0, 5000], "reserves.releaseDays": [0, 365], "holds.newSellerDays": [0, 365], "protection.windowDays": [1, 365], "cases.sellerResponseHours": [1, 720] };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    assert.deepEqual(parsePolicy(key, String(min)), { ok: true, value: min, stored: String(min) }, key);
    assert.equal(parsePolicy(key, String(max)).ok, true, key);
    for (const bad of [String(min - 1), String(max + 1), "", " 7", "7.5", "07", "1e2", "ten", "-1", null, undefined]) assert.equal(parsePolicy(key, bad).ok, false, key + " " + bad);
  }
});

test("on/off, one-of and several-of values only accept their listed choices", () => {
  assert.deepEqual(parsePolicy("reviews.premoderate", "1"), { ok: true, value: true, stored: "1" });
  assert.deepEqual(parsePolicy("reviews.premoderate", "0"), { ok: true, value: false, stored: "0" });
  for (const bad of ["true", "yes", "2", ""]) assert.equal(parsePolicy("reviews.premoderate", bad).ok, false, bad);
  assert.equal(parsePolicy("protection.shortfallPayer", "seller_only").ok, true);
  for (const bad of ["Seller_only", "nobody", "seller_only,platform"]) assert.equal(parsePolicy("protection.shortfallPayer", bad).ok, false, bad);
  // A set is stored in the order the options are listed, so the same choice is always the same text.
  assert.deepEqual(parsePolicy("badges.types", "INSURANCE,LICENSE"), { ok: true, value: ["LICENSE", "INSURANCE"], stored: "LICENSE,INSURANCE" });
  for (const bad of ["LICENSE,LICENSE", "BACKGROUND", "LICENSE,", ",LICENSE", "license"]) assert.equal(parsePolicy("badges.types", bad).ok, false, bad);
});

test("an unset policy is not configured and never becomes the recommended value", () => {
  assert.deepEqual(readPolicy([], "cases.sellerResponseHours"), { configured: false });
  assert.deepEqual(readPolicy(rowsFor({ "reserves.releaseDays": "90" }), "cases.sellerResponseHours"), { configured: false });
  const broken = readPolicy(rowsFor({ "cases.sellerResponseHours": "0" }), "cases.sellerResponseHours");
  assert.equal(broken.configured, false);
  assert.ok(broken.problem);
  assert.equal(JSON.stringify(broken).includes("48"), false);
  const states = policyStates([]);
  assert.equal(states.length, POLICY_KEYS.length);
  assert.ok(states.every((s) => s.configured === false && s.stored === null && s.recommended === POLICY_DEFS[s.key].recommended));
  const some = policyStates(rowsFor({ "cases.sellerResponseHours": "24", "reviews.premoderate": "9" }));
  assert.deepEqual(some.filter((s) => s.configured || s.stored).map((s) => [s.key, s.configured, s.stored]), [["cases.sellerResponseHours", true, "24"], ["reviews.premoderate", false, "9"]]);
});

test("a snapshot names every unset key, and returns only what's set", () => {
  const rows = rowsFor({ "cases.sellerResponseHours": "48", "protection.windowDays": "90" });
  assert.deepEqual(resolvePolicies(rows, ["cases.sellerResponseHours", "protection.windowDays"]), { ok: true, values: { "cases.sellerResponseHours": 48, "protection.windowDays": 90 } });
  const miss = resolvePolicies(rows, ["cases.sellerResponseHours", "returns.windowDays", "badges.types"]);
  assert.deepEqual(miss, { ok: false, missing: ["returns.windowDays", "badges.types"] });
  const text = missingPolicyMessage(miss.missing);
  assert.ok(text.includes("returns.windowDays") && text.includes("badges.types") && !text.includes("cases.sellerResponseHours"));
  assert.equal(/escrow/i.test(text), false);
});

test("values read in words, and basis points read as percent", () => {
  assert.equal(formatPolicyValue(POLICY_DEFS["cases.sellerResponseHours"].spec, "48"), "48 hours");
  assert.equal(formatPolicyValue(POLICY_DEFS["reserves.newSellerBps"].spec, "1000"), "10%");
  assert.equal(formatPolicyValue(POLICY_DEFS["scorecard.defectTargetBps"].spec, "100"), "1%");
  assert.equal(formatPolicyValue(POLICY_DEFS["reviews.premoderate"].spec, "1"), "On");
  assert.equal(formatPolicyValue(POLICY_DEFS["badges.types"].spec, "LICENSE,INSURANCE"), "License, Insurance");
});

test("every policy row is a market.policy.* setting, which the general settings API refuses", async () => {
  for (const key of POLICY_KEYS) assert.equal(isPolicySettingKey(policyKey(key)), true);
  assert.equal(isPolicySettingKey(" Market.Policy.x"), true);
  assert.equal(isPolicySettingKey("market.rules.x"), false);

  const state = { setting: [{ key: "market.policy.cases.sellerResponseHours", value: "48" }, { key: "site.title", value: "Old" }] };
  const db = { setting: {
    findMany: async () => state.setting,
    upsert: async ({ where, update }) => { const r = state.setting.find((s) => s.key === where.key); if (r) r.value = update.value; return r; },
    delete: async ({ where }) => { state.setting = state.setting.filter((s) => s.key !== where.key); },
  } };
  for (const role of ["ADMIN", "SUPER_ADMIN"]) {
    const { default: handler } = loadServer("src/pages/api/admin/settings.ts", { "@/lib/db": { db }, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: "u1", adminRole: role } }) } });
    for (const key of ["market.policy.cases.sellerResponseHours", "market.policy.new.key", " Market.Policy.reviews.premoderate"]) {
      for (const req of [{ method: "POST", body: { key, value: "1" } }, { method: "DELETE", body: { key } }]) {
        const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, setHeader() {} };
        await handler({ headers: {}, query: {}, ...req }, res);
        assert.equal(res.statusCode, 403, role + " " + req.method + " " + key);
      }
    }
    assert.deepEqual(state.setting.map((s) => s.value), ["48", "Old"]);
  }
});

// ---- writing: Super Admin only, audited in the same transaction --------------------------------

function api(role, { auditFails = false, seed = {} } = {}) {
  const state = { settings: new Map(Object.entries(seed).map(([k, v]) => [policyKey(k), v])), audit: [] };
  const setting = {
    findMany: async ({ where }) => where.key.in.filter((k) => state.settings.has(k)).map((key) => ({ key, value: state.settings.get(key) })),
    findUnique: async ({ where }) => (state.settings.has(where.key) ? { key: where.key, value: state.settings.get(where.key) } : null),
  };
  const db = {
    setting,
    $transaction: async (fn) => {
      const before = new Map(state.settings);
      try {
        return await fn({
          setting: { ...setting, upsert: async ({ where, update }) => void state.settings.set(where.key, update.value), delete: async ({ where }) => void state.settings.delete(where.key) },
          auditLog: { create: async ({ data }) => { if (auditFails) throw new Error("audit insert failed"); state.audit.push(data); } },
        });
      } catch (err) {
        state.settings = before;
        throw err;
      }
    },
  };
  const stubs = { "@/lib/db": { db }, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => ({ user: { id: "u1", email: "admin@example.test", adminRole: role } }) } };
  const { default: handler } = loadServer("src/pages/api/admin/market/policy.ts", stubs);
  const lib = loadServer("src/lib/market/policy.ts", stubs);
  return {
    state, lib, db,
    async call(method, body) {
      const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ method, body, headers: {}, query: {} }, res);
      return res;
    },
  };
}

test("anyone on staff can read the policies, and only a Super Admin can change one", async () => {
  const plain = api("ADMIN");
  const seen = await plain.call("GET");
  assert.deepEqual([seen.statusCode, seen.body.canEdit, seen.body.policies.length], [200, false, POLICY_KEYS.length]);
  assert.ok(seen.body.policies.every((p) => p.configured === false));
  assert.equal((await plain.call("POST", { key: "cases.sellerResponseHours", value: "48" })).statusCode, 403);
  assert.equal((await api("NONE").call("GET")).statusCode, 403);
  assert.equal(plain.state.settings.size, 0);
  assert.equal(plain.state.audit.length, 0);
  // The library refuses too, so a caller that forgets the route check still can't write.
  await assert.rejects(plain.lib.changePolicy("cases.sellerResponseHours", "48", { actor: { id: "u1", email: "a@example.test", adminRole: "ADMIN" }, ip: null }, plain.db), (e) => e.code === "policy_super_admin_only");
  assert.equal(plain.state.settings.size, 0);
});

test("a change is saved with one audit row holding the old and new value, and a repeat changes nothing", async () => {
  const boss = api("SUPER_ADMIN");
  const saved = await boss.call("POST", { key: "cases.sellerResponseHours", value: "48" });
  assert.deepEqual([saved.statusCode, saved.body.changed, saved.body.policies.find((p) => p.key === "cases.sellerResponseHours").stored], [200, true, "48"]);
  assert.equal((await boss.call("POST", { key: "cases.sellerResponseHours", value: "48" })).body.changed, false);
  assert.equal((await boss.call("POST", { key: "cases.sellerResponseHours", value: "24" })).body.changed, true);
  assert.deepEqual(boss.state.audit.map((a) => [a.action, a.actorId, a.resourceId, a.metadata]), [
    ["market.policy.changed", "u1", "market.policy.cases.sellerResponseHours", { key: "market.policy.cases.sellerResponseHours", from: null, to: "48" }],
    ["market.policy.changed", "u1", "market.policy.cases.sellerResponseHours", { key: "market.policy.cases.sellerResponseHours", from: "48", to: "24" }],
  ]);
  // A set is saved in its canonical order.
  await boss.call("POST", { key: "badges.types", value: "INSURANCE,LICENSE" });
  assert.equal(boss.state.settings.get("market.policy.badges.types"), "LICENSE,INSURANCE");
});

test("clearing a policy deletes the row, audits it, and the feature is off again", async () => {
  const boss = api("SUPER_ADMIN", { seed: { "protection.windowDays": "90" } });
  const res = await boss.call("POST", { key: "protection.windowDays", value: null });
  assert.deepEqual([res.statusCode, res.body.changed, res.body.policies.find((p) => p.key === "protection.windowDays").configured], [200, true, false]);
  assert.equal(boss.state.settings.has("market.policy.protection.windowDays"), false);
  assert.deepEqual(boss.state.audit.map((a) => a.metadata), [{ key: "market.policy.protection.windowDays", from: "90", to: null }]);
  assert.equal((await boss.call("POST", { key: "protection.windowDays", value: null })).body.changed, false);
});

test("bad changes are refused, and a change that can't be audited isn't kept", async () => {
  const boss = api("SUPER_ADMIN");
  for (const body of [
    { key: "protection.windowDays", value: "0" }, { key: "protection.windowDays", value: "366" }, { key: "reserves.newSellerBps", value: "5001" },
    { key: "reviews.premoderate", value: "yes" }, { key: "badges.types", value: "BACKGROUND" }, { key: "market.enabled", value: "1" },
    { key: "protection.windowDays", value: 90 }, { key: "protection.windowDays" }, {}, { key: "protection.windowDays", value: "90", extra: 1 },
  ]) assert.equal((await boss.call("POST", body)).statusCode, 400, JSON.stringify(body));
  assert.equal(boss.state.settings.size, 0);
  assert.equal(boss.state.audit.length, 0);
  assert.equal((await boss.call("PUT", {})).statusCode, 405);
  const bad = api("SUPER_ADMIN", { auditFails: true });
  await assert.rejects(bad.call("POST", { key: "protection.windowDays", value: "90" }), /audit insert failed/);
  assert.equal(bad.state.settings.size, 0);
  const badClear = api("SUPER_ADMIN", { auditFails: true, seed: { "protection.windowDays": "90" } });
  await assert.rejects(badClear.call("POST", { key: "protection.windowDays", value: null }), /audit insert failed/);
  assert.equal(badClear.state.settings.get("market.policy.protection.windowDays"), "90");
});

test("getPolicy and getPolicySnapshot read fresh, inside the caller's transaction, and throw naming what's unset", async () => {
  const { lib, db, state } = api("SUPER_ADMIN", { seed: { "cases.sellerResponseHours": "48" } });
  assert.deepEqual(await lib.getPolicy("cases.sellerResponseHours", db), { configured: true, value: 48 });
  assert.deepEqual(await lib.getPolicy("returns.windowDays", db), { configured: false });
  assert.deepEqual(await lib.getPolicySnapshot(["cases.sellerResponseHours"], db), { "cases.sellerResponseHours": 48 });
  await assert.rejects(lib.getPolicySnapshot(["cases.sellerResponseHours", "returns.windowDays", "protection.windowDays"], db), (e) => e.code === "policy_not_configured" && e.status === 503 && e.message.includes("returns.windowDays") && e.message.includes("protection.windowDays") && !e.message.includes("cases.sellerResponseHours"));
  // The values are copied out, so a later change doesn't move a snapshot already taken.
  const taken = await lib.getPolicySnapshot(["cases.sellerResponseHours"], db);
  state.settings.set("market.policy.cases.sellerResponseHours", "24");
  assert.equal(taken["cases.sellerResponseHours"], 48);
  assert.equal((await lib.getPolicySnapshot(["cases.sellerResponseHours"], db))["cases.sellerResponseHours"], 24);
});
