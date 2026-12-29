// The launch gate against a real, throwaway Postgres (SP-M5h): the switches route, the sign-off and drill
// APIs, the append-only rows and "Run for a day". See _market-db.mjs for how to run it.
// Sign-offs can't be deleted, so each test first puts the gate in the state it needs.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { disconnect, user } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { base, buyer, db, live, paid, parkLive, plainAdmin, prepare, quiet, rnd, site, skip, stripe, superAdmin, timeout } from "./_market-money.mjs";

const saved = [process.env.VERCEL_ENV, process.env.FNO_MARKET_PROD_UNLOCK];
const put = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
const on = (name) => { put("VERCEL_ENV", name); delete process.env.FNO_MARKET_PROD_UNLOCK; };
const FLAGS = ["market.checkoutEnabled", "market.bookingEnabled", "market.headerLink", "market.automaticTax"];
let member;
before(async () => { await prepare(); if (!skip) member = { ...buyer, adminRole: "NONE" }; });
after(async () => {
  put("VERCEL_ENV", saved[0]); put("FNO_MARKET_PROD_UNLOCK", saved[1]);
  await db?.setting.deleteMany({ where: { key: { in: FLAGS } } });
  await parkLive();
  await disconnect();
});

/** The real switches code, so what counts is VERCEL_ENV. */
const stubs = (over = {}) => {
  const { ["@/lib/market/flags"]: _fake, ...rest } = base;
  return { ...rest, "@/lib/market/readiness": { staticReadiness: () => ({ keyMode: "test", webhookSecretPresent: true }), runReadinessProbes: async () => ({ connect: "unknown", tax: "unknown" }) }, ...over };
};
async function call(route, { as = null, method = "POST", body = {}, query = {} } = {}, over) {
  site.session = as;
  const handler = loadServer("src/pages/api/admin/market/" + route + ".ts", stubs(over)).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, body, query, headers: {}, socket: {} }, res));
  return res;
}
const row = (item, status = "SIGNED", environment = "production") => db.marketGateSignoff.create({ data: { item, status, environment, evidence: "set by a test", autoCheck: [], signedBy: superAdmin.id } });
const setGate = async (status, environment = "production") => { for (const n of [1, 2, 3, 4, 5, 6]) await row(n, status, environment); };
const flag = (key, value = "1", as = superAdmin) => call("flags", { as, body: { key, value } }, { "@/lib/market/documents": { latestBuyerTerms: async () => ({}), buyerTermsUsable: () => true } });
const stored = async (key) => (await db.setting.findUnique({ where: { key } }))?.value ?? null;
const off = () => db.setting.deleteMany({ where: { key: { in: FLAGS } } });

test("production: every gated switch waits for all six sign-offs of that site", { skip }, async () => {
  on("production");
  await off();
  await db.setting.create({ data: { key: "market.automaticTax", value: "1" } });
  await setGate("WITHDRAWN");
  // Six signatures on Preview unlock nothing here.
  await setGate("SIGNED", "preview");
  for (const key of FLAGS.slice(0, 3)) {
    const r = await flag(key);
    assert.deepEqual([r.code, await stored(key)], [400, null], key);
    assert.match(r.body.error, /Still missing: 1, 2, 3, 4, 5, 6/);
  }
  await setGate("SIGNED");
  await row(4, "WITHDRAWN");
  for (const key of FLAGS.slice(0, 3)) {
    const r = await flag(key);
    assert.deepEqual([r.code, await stored(key)], [400, null], key);
    assert.match(r.body.error, /Still missing: 4\./);
  }
  await row(4);
  assert.equal((await flag("market.headerLink", "1", plainAdmin)).code, 403);
  assert.equal(await stored("market.headerLink"), null);
  for (const key of FLAGS.slice(0, 3)) assert.deepEqual([(await flag(key)).code, await stored(key)], [200, "1"], key);
  // Off always works, also with nothing signed.
  await setGate("WITHDRAWN");
  for (const key of FLAGS.slice(0, 3)) assert.deepEqual([(await flag(key, "0")).code, await stored(key)], [200, "0"], key);
});

test("a sign-off that's being withdrawn stops a switch that was asked for at the same moment", { skip }, async () => {
  on("production");
  await off();
  await setGate("SIGNED");
  const { lockGate } = loadServer("src/lib/market/gate-signoffs.ts", stubs());
  let locked, finish;
  const ready = new Promise((r) => (locked = r)), go = new Promise((r) => (finish = r));
  const withdrawal = db.$transaction(async (tx) => {
    await lockGate(tx);
    await tx.marketGateSignoff.create({ data: { item: 6, status: "WITHDRAWN", environment: "production", evidence: "set by a test", autoCheck: [], signedBy: superAdmin.id } });
    locked();
    await go;
  }, { timeout: 10_000 });
  await ready;
  const asked = flag("market.headerLink");
  await new Promise((r) => setTimeout(r, 400));
  finish();
  await withdrawal;
  assert.deepEqual([(await asked).code, await stored("market.headerLink")], [400, null]);
});

test("sign-offs and drill results can't be changed or deleted, not even by hand", { skip }, async () => {
  const s = await row(1, "SIGNED", "test-" + rnd());
  const d = await db.marketDrillRun.create({ data: { drill: "D1", environment: "test-" + rnd(), stripeMode: "test", simulated: false, result: "FAIL", notes: "by a test", ranBy: superAdmin.id } });
  for (const [table, id] of [["MarketGateSignoff", s.id], ["MarketDrillRun", d.id]]) {
    const column = table === "MarketDrillRun" ? "notes" : "evidence";
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = 'x' WHERE "id" = '${id}'`), /append-only/);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "id" = '${id}'`), /append-only/);
    await assert.rejects(db.$executeRawUnsafe(`TRUNCATE "${table}"`), /append-only/);
  }
  await assert.rejects(row(7), /MarketGateSignoff_item/);
});

test("signing: Super Admin only, never while something is red, and withdrawing needs a reason", { skip }, async () => {
  on("production");
  await setGate("WITHDRAWN");
  const send = (body, as = superAdmin) => call("launch-gate/sign", { as, body: { evidence: "I read all of the results.", ...body } });
  const last = () => db.marketGateSignoff.findFirst({ orderBy: { seq: "desc" } });
  const start = (await last()).seq;
  const good = { item: 1, action: "sign", reference: "Preview drills, 24 December" };
  for (const as of [plainAdmin, member, null]) assert.equal((await send(good, as)).code, 403);
  assert.match((await send({ ...good, reference: null })).body.error, /Preview site/);
  assert.match((await send({ ...good, item: 3 })).body.error, /can't be signed yet/);
  assert.match((await send({ item: 5, action: "sign", reference: good.reference })).body.error, /deployment/);
  assert.equal((await send({ ...good, item: 7 })).code, 400);
  assert.equal((await send({ ...good, environment: "preview" })).code, 400, "the site can't be chosen");
  assert.equal((await last()).seq, start, "none of these saved anything");

  const ok = await send(good);
  assert.deepEqual([ok.code, ok.body.unsigned], [200, [2, 3, 4, 5, 6]]);
  const signed = await last();
  assert.deepEqual([signed.item, signed.status, signed.environment, signed.signedBy, signed.reference], [1, "SIGNED", "production", superAdmin.id, good.reference]);
  assert.equal(await db.auditLog.count({ where: { action: "market.gate.signed", resourceId: signed.id, actorId: superAdmin.id } }), 1);

  assert.equal((await send({ item: 1, action: "withdraw", evidence: "no" })).code, 400);
  assert.equal((await send({ item: 1, action: "withdraw" }, plainAdmin)).code, 403);
  assert.deepEqual((await send({ item: 1, action: "withdraw" })).body.unsigned, [1, 2, 3, 4, 5, 6]);
  assert.equal(await db.auditLog.count({ where: { action: "market.gate.withdrawn", resourceId: (await last()).id } }), 1);
  assert.equal((await send({ item: 1, action: "withdraw" })).code, 409);
  // Any admin can read it. Nothing asks Stripe for them.
  let probed = 0;
  const probe = { "@/lib/market/readiness": { staticReadiness: () => ({ keyMode: "test", webhookSecretPresent: true }), runReadinessProbes: async () => { probed += 1; return { connect: "enabled", tax: "enabled" }; } } };
  assert.equal((await call("launch-gate/index", { as: plainAdmin, method: "GET" }, probe)).code, 200);
  assert.equal(probed, 0);
  assert.equal((await call("launch-gate/index", { as: superAdmin, method: "GET" }, probe)).code, 200);
  assert.equal(probed, 1);
  assert.equal((await call("launch-gate/index", { as: member, method: "GET" }, probe)).code, 403);
});

test("drills: the server decides whether it was simulated, and a pass needs a paid order", { skip }, async () => {
  const send = (body, as = superAdmin) => call("drills", { as, body: { drill: "D1", result: "PASS", notes: "Both sellers were paid.", ...body } });
  assert.equal((await send({ result: "FAIL" }, plainAdmin)).code, 403, "recording is for Super Admins");
  assert.equal((await call("drills", { as: plainAdmin, method: "GET" })).code, 200, "reading isn't");
  delete process.env.VERCEL_ENV; // The orders are made as anywhere else. Only the drills run on Preview.
  const sim = await paid(stripe());
  const real = await paid(live());
  on("preview");
  const latest = () => db.marketDrillRun.findFirst({ orderBy: { seq: "desc" } });
  assert.equal((await send({ orderRef: sim.orderId }, member)).code, 403);
  assert.match((await send({})).body.error, /needs one/);
  assert.match((await send({ orderRef: "nope" })).body.error, /no marketplace order/);
  assert.equal((await send({ orderRef: sim.orderId, simulated: false })).code, 400, "it can't be claimed");
  await db.setting.upsert({ where: { key: "market.stripeMode" }, create: { key: "market.stripeMode", value: "test" }, update: { value: "test" } });
  try {
    assert.equal((await send({ orderRef: sim.orderId })).code, 201);
    let r = await latest();
    assert.deepEqual([r.simulated, r.stripeMode, r.environment, r.ranBy], [true, "test", "preview", superAdmin.id]);
    assert.equal((await send({ orderRef: real.orderId })).code, 201);
    r = await latest();
    assert.equal(r.simulated, false);
    assert.equal(await db.auditLog.count({ where: { action: "market.drill.recorded", resourceId: r.id } }), 1);
    await db.marketOrder.update({ where: { id: real.orderId }, data: { paidAt: null } });
    assert.match((await send({ orderRef: real.orderId })).body.error, /never paid/);
    assert.equal((await send({ result: "FAIL" })).code, 201, "a failure needs no order");
  } finally {
    await db.setting.deleteMany({ where: { key: "market.stripeMode" } });
    await db.marketOrder.update({ where: { id: real.orderId }, data: { paidAt: new Date() } });
  }
});

test("drills: a live pass needs the unlocked production site and an order paid in live mode, and counts there only", { skip }, async () => {
  const send = (over = {}) => call("drills", { as: superAdmin, body: { drill: "D2", result: "PASS", notes: "Every cent went back.", ...over } });
  delete process.env.VERCEL_ENV;
  const real = await paid(live()), sim = await paid(stripe());
  const session = (orderId, id) => db.marketPayment.updateMany({ where: { orderId }, data: { stripeCheckoutSessionId: id } });
  const [was] = await db.marketPayment.findMany({ where: { orderId: real.orderId } });
  const wasSim = await db.marketPayment.findFirst({ where: { orderId: sim.orderId } });
  const runs = () => db.marketDrillRun.count({ where: { orderRef: { in: [real.orderId, sim.orderId] } } });
  await db.setting.upsert({ where: { key: "market.stripeMode" }, create: { key: "market.stripeMode", value: "live" }, update: { value: "live" } });
  try {
    on("production");
    process.env.FNO_MARKET_PROD_UNLOCK = "1";
    assert.match((await send({ orderRef: real.orderId })).body.error, /real card/, "a test mode session");
    await session(real.orderId, "cs_live_" + rnd());
    await session(sim.orderId, "cs_live_" + rnd());
    assert.match((await send({ orderRef: sim.orderId })).body.error, /real card/, "a simulated order");
    delete process.env.FNO_MARKET_PROD_UNLOCK;
    assert.match((await send({ orderRef: real.orderId })).body.error, /real card/, "still locked");
    on("preview");
    process.env.FNO_MARKET_PROD_UNLOCK = "1";
    assert.match((await send({ orderRef: real.orderId })).body.error, /real card/, "not production");
    assert.equal(await runs(), 0);
    on("production");
    process.env.FNO_MARKET_PROD_UNLOCK = "1";
    assert.equal((await send({ orderRef: real.orderId })).code, 201);
    const r = await db.marketDrillRun.findFirst({ orderBy: { seq: "desc" } });
    assert.deepEqual([r.environment, r.stripeMode, r.simulated, r.orderRef], ["production", "live", false, real.orderId]);
    assert.equal(await db.auditLog.count({ where: { action: "market.drill.recorded", resourceId: r.id } }), 1);
    const d2 = async () => (await loadServer("src/lib/market/launch-gate.ts", stubs()).loadGateEvidence({ probe: false })).find((e) => e.item === 1).checks[1].text;
    assert.match(await d2(), /^D2 passed with real Stripe/);
    await db.marketDrillRun.create({ data: { drill: "D2", environment: "preview", stripeMode: "test", simulated: false, result: "FAIL", notes: "by a test", ranBy: superAdmin.id } });
    assert.match(await d2(), /^D2 passed/, "Preview has no say here");
    on("preview");
    assert.match(await d2(), /^D2 failed/, "and production none there");
  } finally {
    on("preview");
    await db.setting.deleteMany({ where: { key: "market.stripeMode" } });
    await session(real.orderId, was.stripeCheckoutSessionId);
    await session(sim.orderId, wasSim.stripeCheckoutSessionId);
  }
});

/** Runs `work` in a transaction that's always undone: a published document can't be put back by hand. */
async function undone(work) {
  const undo = new Error("undo");
  await assert.rejects(db.$transaction(async (tx) => { await work(tx); throw undo; }, { timeout: 30_000 }), (err) => { if (err !== undo) throw err; return true; });
}
async function publish(tx, kind, title, body) {
  const { _max } = await tx.marketDocument.aggregate({ where: { kind }, _max: { version: true } });
  await tx.marketDocument.updateMany({ where: { kind, status: "PUBLISHED" }, data: { status: "RETIRED" } });
  return tx.marketDocument.create({ data: { kind, version: (_max.version ?? 0) + 1, title, body, bodyHash: rnd(), status: "PUBLISHED", publishedAt: new Date(), createdBy: "test" } });
}
const pilot = (tx, ownerUserId) => tx.seller.create({ data: { ownerUserId, displayName: "Pilot " + rnd(), slug: "pilot-" + rnd(), status: "ACTIVE", createdByAdminId: "test" } });
const accept = (tx, doc, seller) => tx.marketDocumentAcceptance.create({ data: { documentId: doc.id, userId: seller.ownerUserId, sellerId: seller.id, typedName: "Pat", bodyHash: doc.bodyHash } });
const item4 = async (tx, over) => (await loadServer("src/lib/market/launch-gate.ts", stubs({ "@/lib/db": { db: tx }, ...over })).loadGateEvidence({ probe: false })).find((e) => e.item === 4);

test("a published seller agreement that's still marked as a draft keeps item 4 red on production", { skip }, async () => {
  const label = "DRAFT, not counsel reviewed";
  // Every policy value is set, so the agreement is what decides.
  const policy = { "@/lib/market/policy": { loadPolicyStates: async () => Object.keys(loadServer("src/lib/market/policy-core.ts", {}).POLICY_DEFS).map((key) => ({ key, configured: true })), getPolicy: async () => ({ configured: false }), getPolicyNumber: async () => 14 } };
  const owner = await user();
  await undone(async (tx) => {
    await tx.seller.updateMany({ where: { status: "ACTIVE" }, data: { status: "SUSPENDED" } });
    const seller = await pilot(tx, owner.id);
    await publish(tx, "BUYER_TERMS", "Terms", "Final text.");
    // Other test files leave orders without an acceptance behind, and those turn item 4 red too.
    const noOrders = new Proxy(tx, { get: (t, k) => (k === "marketOrder" ? { count: async () => 0 } : t[k]) });
    const now = async () => { const e = await item4(noOrders, policy); return [e.state, e.checks[0].state]; };
    for (const [title, body] of [["Agreement", label + ".\n\nText."], ["Agreement", "# Agreement\n\n" + label + "\n\nText."], [label + ": agreement", "Text."]]) {
      await accept(tx, await publish(tx, "SELLER_AGREEMENT", title, body), seller);
      on("production");
      assert.deepEqual(await now(), ["not_met", "not_met"], title + " / " + body);
      on("preview");
      assert.deepEqual(await now(), ["met", "met"], "a draft is fine for trying things out");
    }
    on("production");
    await accept(tx, await publish(tx, "SELLER_AGREEMENT", "Agreement", "Final text."), seller);
    assert.deepEqual(await now(), ["met", "met"]);
  });
});

test("a seller who only signed the previous agreement hasn't signed the latest one", { skip }, async () => {
  on("production");
  const owner = await user();
  await undone(async (tx) => {
    const seller = await pilot(tx, owner.id);
    const waiting = async () => (await item4(tx)).checks.find((c) => /latest agreement/.test(c.text)).text.includes(seller.displayName);
    const one = await publish(tx, "SELLER_AGREEMENT", "Agreement", "Version one.");
    assert.equal(await waiting(), true, "nothing signed yet");
    await accept(tx, one, seller);
    assert.equal(await waiting(), false);
    const two = await publish(tx, "SELLER_AGREEMENT", "Agreement", "Version two.");
    assert.equal(await waiting(), true, "version one doesn't count for version two");
    await accept(tx, two, seller);
    assert.equal(await waiting(), false);
  });
});

test("the gate names a switch that's on without all sign-offs, and leaves it on", { skip }, async () => {
  const early = async () => (await call("launch-gate/index", { as: plainAdmin, method: "GET" })).body.onWithoutSignoff;
  const set = (key, value) => db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  on("production");
  await off();
  await setGate("SIGNED");
  await set("market.headerLink", "1");
  await set("market.checkoutEnabled", "1");
  await set("market.bookingEnabled", "0");
  await set("market.automaticTax", "1");
  assert.deepEqual(await early(), []);
  await row(2, "WITHDRAWN");
  assert.deepEqual(await early(), ["market.checkoutEnabled", "market.headerLink"]);
  assert.deepEqual([await stored("market.checkoutEnabled"), await stored("market.headerLink")], ["1", "1"], "reading it switches nothing off");
  on("preview");
  await setGate("WITHDRAWN", "preview");
  assert.deepEqual(await early(), [], "Preview has no lock");
  on("production");
  await off();
  assert.deepEqual(await early(), []);
});

const DAY = 86_400_000;
const dayText = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);

test("Run for a day: Super Admin only, finished days only, and a failed try is saved as failed", { skip }, async () => {
  on("preview");
  const s = live();
  const send = (day, as = superAdmin, gw = s.gw) => { site.gw = gw; return call("reconcile-runs", { as, body: { day } }); };
  const day = dayText(300);
  const rows = () => db.marketReconcileRun.findMany({ where: { day }, orderBy: { seq: "asc" } });
  try {
    for (const as of [plainAdmin, member, null]) assert.equal((await send(day, as)).code, 403);
    assert.equal((await send(dayText(0))).code, 400);
    assert.equal((await send("2026-02-30")).code, 400);
    assert.equal((await rows()).length, 0);
    const ok = await send(day);
    assert.deepEqual([ok.code, ok.body.failed], [200, false]);
    const bad = await send(day, superAdmin, { ...s.gw, listBalanceTransactions: async () => { throw timeout(); } });
    assert.deepEqual([bad.code, bad.body.failed, bad.body.report], [200, true, null]);
    assert.deepEqual((await rows()).map((r) => [r.environment, r.failed, r.incomplete, r.automatic, r.ranBy]), [["preview", false, false, false, superAdmin.id], ["preview", true, true, false, superAdmin.id]]);
    assert.equal(await db.auditLog.count({ where: { action: "market.reconcile.run", resourceId: { in: (await rows()).map((r) => r.id) } } }), 2);
    const list = await call("reconcile-runs", { as: plainAdmin, method: "GET" });
    assert.equal(list.body.runs[0].failed, true);
    const one = await call("reconcile-runs", { as: plainAdmin, method: "GET", query: { id: ok.body.runId } });
    assert.equal(one.body.run.report.incomplete, false);
    on("production");
    assert.equal((await call("reconcile-runs", { as: plainAdmin, method: "GET", query: { id: ok.body.runId } })).code, 404);
  } finally { site.gw = null; await db.marketReconcileRun.deleteMany({ where: { day } }); }
});

test("clean days come from this site's own runs, and a later try that broke off undoes one", { skip }, async () => {
  on("preview");
  const key = "market.policy.launch.reconcileDays";
  const before = await db.setting.findUnique({ where: { key } });
  await db.setting.upsert({ where: { key }, create: { key, value: "3" }, update: { value: "3" } });
  const made = [];
  const add = async (back, over = {}) => {
    const from = new Date(dayText(back)), to = new Date(from.getTime() + DAY);
    made.push((await db.marketReconcileRun.create({ data: { day: dayText(back), from, to, environment: "preview", automatic: true, failed: false, incomplete: false, stripeSimulated: false, alerted: false, alertedIncomplete: false, ranBy: "test", ...over } })).id);
  };
  const { loadGateEvidence } = loadServer("src/lib/market/launch-gate.ts", stubs());
  const days = async () => (await loadGateEvidence({ probe: false })).find((e) => e.item === 2).checks[0];
  try {
    await add(1); await add(2); await add(3, { environment: "production" });
    assert.match((await days()).text, /^2 clean days/);
    await add(3);
    assert.deepEqual([(await days()).state, (await days()).text.slice(0, 12)], ["met", "3 clean days"]);
    await add(2, { incomplete: true });
    assert.match((await days()).text, /^1 clean day .*couldn't cover everything/);
    assert.equal((await days()).state, "not_met");
    await add(2);
    assert.equal((await days()).state, "met");
  } finally {
    await db.marketReconcileRun.deleteMany({ where: { id: { in: made } } });
    if (before) await db.setting.update({ where: { key }, data: { value: before.value } }); else await db.setting.deleteMany({ where: { key } });
  }
});

test("a slow check that started earlier doesn't replace a newer one that found something", { skip }, async () => {
  on("preview");
  const s = live();
  const back = 40, day = dayText(back);
  const run = (gw) => loadServer("src/lib/market/reconcile-daily.ts", stubs()).reconcileDay({ day, by: { actor: { id: superAdmin.id, email: superAdmin.email }, ip: null }, loadGateway: async () => gw });
  const shared = { journalId: "test:" + rnd(), type: "ADJUSTMENT", simulated: false, createdAt: new Date(Date.parse(day) + 3_600_000) };
  let reading, finish;
  const started = new Promise((r) => (reading = r)), go = new Promise((r) => (finish = r));
  try {
    const slow = run({ ...s.gw, listBalanceTransactions: async () => { reading(); await go; return { data: [], hasMore: false }; } });
    await started;
    await db.marketLedgerEntry.createMany({ data: [
      { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_CASH", amountCents: 900, stripeRef: "ch_tst_" + rnd() },
      { ...shared, idempotencyKey: "test:" + rnd(), account: "PLATFORM_REVENUE", amountCents: -900 },
    ] });
    await new Promise((r) => setTimeout(r, 20));
    await run(s.gw);
    finish();
    await slow;
    const rows = await db.marketReconcileRun.findMany({ where: { day }, orderBy: { seq: "asc" } });
    // Ledger rows can't be deleted, so an earlier run of this test may have left some.
    const [newer, older] = rows.map((r) => r.varianceCount);
    assert.deepEqual([rows.length, newer], [2, older + 1], "the slow one is saved last");
    const { loadDayRuns, lastRun } = loadServer("src/lib/market/reconcile-runs.ts", stubs());
    const { latestByDay, cleanStreak } = loadServer("src/lib/market/gate-core.ts", {});
    const all = await loadDayRuns("preview", new Date());
    assert.equal(latestByDay(all).get(day).varianceCount, newer);
    assert.match(cleanStreak(all.filter((r) => r.day === day), day).stop.why, new RegExp("^" + newer + " problem"));
    assert.equal((await lastRun()).varianceCount, newer);
  } finally { await db.marketReconcileRun.deleteMany({ where: { day } }); }
});

test("a check of a whole day through the range form is dated by its start too", { skip }, async () => {
  on("preview");
  const s = live();
  const day = dayText(41), from = new Date(day), to = new Date(from.getTime() + DAY);
  let began;
  site.gw = { ...s.gw, listBalanceTransactions: async () => { began ??= Date.now(); await new Promise((r) => setTimeout(r, 60)); return { data: [], hasMore: false }; } };
  try {
    assert.equal((await call("ledger/reconcile", { as: superAdmin, body: { from: from.toISOString(), to: to.toISOString() } })).code, 200);
    const saved = await db.marketReconcileRun.findFirstOrThrow({ where: { day } });
    assert.ok(saved.ranAt.getTime() <= began, "it started before it read anything");
  } finally { site.gw = null; await db.marketReconcileRun.deleteMany({ where: { day } }); }
});

test("a clean longer range closes no day, so the nightly job and the gate agree about a day that failed", { skip }, async () => {
  put("VERCEL_ENV", undefined);
  const s = live();
  await paid(s);
  on("preview");
  const key = "market.policy.launch.reconcileDays";
  const before = await db.setting.findUnique({ where: { key } });
  await db.setting.upsert({ where: { key }, create: { key, value: "3" }, update: { value: "3" } });
  const { reconcileYesterday, openCheckDays } = loadServer("src/lib/market/reconcile-daily.ts", stubs());
  const { loadGateEvidence } = loadServer("src/lib/market/launch-gate.ts", stubs());
  // The nights after today. Today is the day that fails.
  const night = new Date(Date.parse(dayText(0)) + DAY + 5_000), next = new Date(night.getTime() + DAY);
  const day = dayText(0), nextDay = dayText(-1);
  const stop = async (now) => (await loadGateEvidence({ probe: false, now })).find((e) => e.item === 2).checks[0].text;
  const mine = { environment: "preview", from: { gte: new Date(dayText(40)) } };
  try {
    await db.marketReconcileRun.deleteMany({ where: mine });
    await quiet(() => reconcileYesterday({ now: night, loadGateway: async () => { throw timeout(); } }));
    await db.marketReconcileRun.create({ data: { environment: "preview", day: null, from: new Date(dayText(1)), to: new Date(dayText(-1)), ranAt: night, incomplete: false, ranBy: "test" } });
    assert.ok((await openCheckDays(night)).includes(day), "the range didn't close it");
    assert.match(await stop(night), new RegExp("stops at " + day + ": the check failed"));
    await reconcileYesterday({ now: next, loadGateway: async () => s.gw });
    const own = await db.marketReconcileRun.findMany({ where: { environment: "preview", day }, orderBy: { seq: "asc" } });
    assert.deepEqual(own.map((r) => r.failed), [true, false], "so the nightly job tried it again");
    assert.ok(!(await openCheckDays(next)).includes(day));
    assert.doesNotMatch(await stop(next), new RegExp("stops at (" + day + "|" + nextDay + "): (the check failed|no check)"));
  } finally {
    await db.marketReconcileRun.deleteMany({ where: mine });
    if (before) await db.setting.update({ where: { key }, data: { value: before.value } }); else await db.setting.deleteMany({ where: { key } });
  }
});
