import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadServer, loadTs } from "./_market-load.mjs";

const { OPTIONAL_RULES, RULE_DEFAULTS, RULE_NAMES, RULE_LABELS, RULE_LIMITS, parseRule, requireRules, ruleKey, ruleStates } = await loadTs("src/lib/market/rules-core.ts");

const APPROVED = { autoDeliveryDays: "14", payoutDelayDays: "7", payoutCadence: "weekly:MON", newSellerDelayDays: "14", newSellerPeriodDays: "90", reservationMinutes: "30", balanceDueDays: "7", serviceReleaseDays: "7", cancelFreeHours: "48" };
const rows = (over = {}) => Object.entries({ ...APPROVED, ...over }).filter(([, v]) => v !== null).map(([k, value]) => ({ key: ruleKey(k), value }));

test("the migration inserts every approved rule, and never over an existing value", () => {
  const sql = fs.readFileSync(new URL("../../prisma/migrations/20261229_market_m3a_orders/migration.sql", import.meta.url), "utf8");
  const found = Object.fromEntries([...sql.matchAll(/\('market\.rules\.(\w+)', '([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(found, APPROVED);
  assert.deepEqual(Object.keys(found).sort(), RULE_NAMES.filter((n) => !(n in RULE_DEFAULTS) && !OPTIONAL_RULES.includes(n)).sort());
  assert.match(sql, /ON CONFLICT \("key"\) DO NOTHING/);
  assert.ok(ruleStates(rows()).every((r) => r.problem === null));
});

test("only the notice about bookings with no outcome has a default, and a saved value beats it", () => {
  assert.deepEqual(RULE_DEFAULTS, { bookingOverdueDays: "3", bookingReminderHours: "24" });
  assert.deepEqual(requireRules([], ["bookingOverdueDays"]), { bookingOverdueDays: 3 });
  assert.deepEqual(requireRules([{ key: ruleKey("bookingOverdueDays"), value: "5" }], ["bookingOverdueDays"]), { bookingOverdueDays: 5 });
  assert.throws(() => requireRules([{ key: ruleKey("bookingOverdueDays"), value: "0" }], ["bookingOverdueDays"]), (e) => e.code === "rules_not_configured");
  assert.deepEqual(ruleStates([]).filter((r) => !r.problem), [{ name: "bookingOverdueDays", value: "3", problem: null }, { name: "bookingReminderHours", value: "24", problem: null }, { name: "holdReviewDays", value: null, problem: null }]);
});

test("the review time for old holds has no fallback: empty is fine on the page, and a job that asked for it would stop", () => {
  assert.deepEqual(OPTIONAL_RULES, ["holdReviewDays"]);
  assert.throws(() => requireRules([], ["holdReviewDays"]), (e) => e.code === "rules_not_configured");
  assert.match(ruleStates([{ key: ruleKey("holdReviewDays"), value: "0" }]).find((r) => r.name === "holdReviewDays").problem, /whole number/);
});

test("values are checked strictly", () => {
  for (const name of Object.keys(RULE_LIMITS)) {
    const { min, max } = RULE_LIMITS[name];
    assert.deepEqual(parseRule(name, String(min)), { ok: true, value: min });
    assert.equal(parseRule(name, String(max)).ok, true);
    for (const bad of [String(min - 1), String(max + 1), "", " 7", "7.5", "07", "1e2", "seven", null, undefined]) assert.equal(parseRule(name, bad).ok, false, name + " " + bad);
  }
  assert.equal(parseRule("reservationMinutes", "29").ok, false);
  assert.deepEqual(parseRule("payoutCadence", "weekly:FRI"), { ok: true, value: { every: "week", day: "FRI" } });
  for (const bad of ["weekly", "weekly:mon", "weekly:XXX", "daily", "7", ""]) assert.equal(parseRule("payoutCadence", bad).ok, false, bad);
});

test("a missing or broken rule stops only the jobs that need it, and says which", () => {
  assert.deepEqual(requireRules(rows(), ["autoDeliveryDays", "payoutCadence"]), { autoDeliveryDays: 14, payoutCadence: { every: "week", day: "MON" } });
  const broken = rows({ autoDeliveryDays: null, reservationMinutes: "10" });
  assert.deepEqual(requireRules(broken, ["payoutDelayDays"]), { payoutDelayDays: 7 });
  assert.throws(() => requireRules(broken, RULE_NAMES), (e) => e.code === "rules_not_configured" && e.message.includes(RULE_LABELS.autoDeliveryDays) && e.message.includes(RULE_LABELS.reservationMinutes) && !e.message.includes(RULE_LABELS.balanceDueDays));
  assert.deepEqual(ruleStates(broken).filter((r) => r.problem).map((r) => [r.name, r.value]), [["autoDeliveryDays", null], ["reservationMinutes", "10"]]);
});

function api(role, { auditFails = false } = {}) {
  const state = { settings: new Map(rows().map((r) => [r.key, r.value])), audit: [] };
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
          setting: { ...setting, upsert: async ({ where, update }) => void state.settings.set(where.key, update.value) },
          auditLog: { create: async ({ data }) => { if (auditFails) throw new Error("audit insert failed"); state.audit.push(data); } },
        });
      } catch (err) {
        state.settings = before;
        throw err;
      }
    },
  };
  const { default: handler } = loadServer("src/pages/api/admin/market/rules.ts", {
    "@/lib/db": { db }, "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => ({ user: { id: "u1", email: "admin@example.test", adminRole: role } }) },
  });
  return {
    state,
    async call(method, body) {
      const res = { statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      await handler({ method, body, headers: {}, query: {} }, res);
      return res;
    },
  };
}

test("only a Super Admin can change a rule, and the change is audited once", async () => {
  const plain = api("ADMIN");
  const seen = await plain.call("GET");
  assert.deepEqual([seen.statusCode, seen.body.canEdit, seen.body.rules.length], [200, false, RULE_NAMES.length]);
  assert.equal((await plain.call("POST", { name: "payoutDelayDays", value: "3" })).statusCode, 403);
  assert.equal((await api("NONE").call("GET")).statusCode, 403);

  const boss = api("SUPER_ADMIN");
  const saved = await boss.call("POST", { name: "payoutDelayDays", value: "10" });
  assert.deepEqual([saved.statusCode, saved.body.changed, saved.body.rules.find((r) => r.name === "payoutDelayDays").value], [200, true, "10"]);
  assert.equal((await boss.call("POST", { name: "payoutDelayDays", value: "10" })).body.changed, false);
  assert.deepEqual(boss.state.audit.map((a) => [a.action, a.actorId, a.metadata]), [["market.rule.changed", "u1", { key: "market.rules.payoutDelayDays", from: "7", to: "10" }]]);
  assert.equal(plain.state.audit.length, 0);
});

test("a bad rule change is refused, and one that can't be audited isn't kept", async () => {
  const boss = api("SUPER_ADMIN");
  for (const body of [{ name: "reservationMinutes", value: "29" }, { name: "market.enabled", value: "1" }, { name: "payoutCadence", value: "daily" }, { name: "payoutDelayDays", value: 3 }, {}]) {
    assert.equal((await boss.call("POST", body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(boss.state.audit.length, 0);
  assert.equal((await boss.call("PUT", {})).statusCode, 405);
  const bad = api("SUPER_ADMIN", { auditFails: true });
  await assert.rejects(bad.call("POST", { name: "payoutDelayDays", value: "10" }), /audit insert failed/);
  assert.equal(bad.state.settings.get("market.rules.payoutDelayDays"), "7");
});
