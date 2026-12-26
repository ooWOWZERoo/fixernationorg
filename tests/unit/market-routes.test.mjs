// Runs the real API handlers and database libs against a small fake database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const clone = (v) => structuredClone(v);
const matches = (row, where) => Object.entries(where).every(([k, v]) => (v && typeof v === "object" ? !v.in || v.in.includes(row[k]) : row[k] === v));

// Only $transaction can write, and it puts everything back when it throws, so a
// change saved without its audit entry fails the test.
function fakeDb(tables, { auditFails = false } = {}) {
  const state = { auditLog: [], ...clone(tables) };
  const table = (name) => ({
    findUnique: async ({ where }) => clone(state[name].find((r) => matches(r, where)) ?? null),
    findUniqueOrThrow: async ({ where }) => clone(state[name].find((r) => matches(r, where))),
    findFirst: async ({ where }) => clone(state[name].find((r) => matches(r, where)) ?? null),
    findMany: async ({ where = {} }) => clone(state[name].filter((r) => matches(r, where))),
    count: async ({ where }) => state[name].filter((r) => matches(r, where)).length,
  });
  const writable = (name) => ({
    ...table(name),
    create: async ({ data }) => {
      if (name === "auditLog" && auditFails) throw new Error("audit insert failed");
      const row = { id: name + "-" + (state[name].length + 1), ...data };
      state[name].push(row);
      return clone(row);
    },
    update: async ({ where, data }) => clone(Object.assign(state[name].find((r) => matches(r, where)), data)),
    updateMany: async ({ where, data }) => {
      const rows = state[name].filter((r) => matches(r, where));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    },
    upsert: async ({ where, create, update }) => {
      const row = state[name].find((r) => matches(r, where));
      if (row) Object.assign(row, update);
      else state[name].push({ ...create });
      return clone(row ?? create);
    },
    delete: async ({ where }) => { state[name] = state[name].filter((r) => !matches(r, where)); },
  });
  const client = (make) => new Proxy({}, { get: (_t, name) => (name === "$queryRaw" ? async () => [] : make(name)) });
  const db = client(table);
  return {
    state,
    db: new Proxy({}, {
      get: (_t, name) => name !== "$transaction" ? db[name] : async (fn) => {
        const before = clone(state);
        try { return await fn(client(writable)); } catch (err) { Object.assign(state, before); throw err; }
      },
    }),
    writableDb: client(writable),
  };
}

const stubs = (db, adminRole) => ({
  "@/lib/db": { db },
  "@/lib/auth": { authOptions: {} },
  "next-auth": { getServerSession: async () => ({ user: { id: "u1", email: "admin@example.test", adminRole } }) },
});

async function call(handler, req) {
  const res = {
    statusCode: 200, body: undefined,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await handler({ headers: {}, query: {}, ...req }, res);
  return res;
}

test("the general settings API can't write or delete a market setting, whoever asks", async () => {
  for (const role of ["ADMIN", "SUPER_ADMIN"]) {
    const f = fakeDb({ setting: [{ key: "market.enabled", value: "0" }, { key: "site.title", value: "Old" }] });
    const { default: handler } = loadServer("src/pages/api/admin/settings.ts", stubs(f.writableDb, role));
    for (const key of ["market.enabled", " market.enabled", "Market.enabled", "market.sim.acct_sim_1", "market.anything"]) {
      for (const req of [{ method: "POST", body: { key, value: "1" } }, { method: "DELETE", body: { key } }]) {
        const res = await call(handler, req);
        assert.equal(res.statusCode, 403, req.method + " " + key);
        assert.match(res.body.error, /Marketplace page/);
      }
    }
    assert.deepEqual(f.state.setting.map((s) => s.value), ["0", "Old"]);
    assert.equal((await call(handler, { method: "GET" })).body.settings.length, 2);
    assert.equal((await call(handler, { method: "POST", body: { key: "site.title", value: "New" } })).statusCode, 200);
    assert.equal(f.state.setting[1].value, "New");
    assert.equal((await call(handler, { method: "DELETE", body: { key: "site.title" } })).statusCode, 200);
    assert.equal(f.state.setting.length, 1);
  }
});

test("a flag change and its audit entry are saved together or not at all", async () => {
  const run = async (opts, role = "SUPER_ADMIN") => {
    const f = fakeDb({ setting: [] }, opts);
    const { default: handler } = loadServer("src/pages/api/admin/market/flags.ts", { ...stubs(f.db, role), "@/lib/stripe": {} });
    return { f, send: () => call(handler, { method: "POST", body: { key: "market.enabled", value: "1" } }) };
  };
  const ok = await run();
  assert.equal((await ok.send()).body.changed, true);
  assert.deepEqual(ok.f.state.auditLog.map((a) => [a.action, a.actorId, a.metadata]), [["market.flag.changed", "u1", { key: "market.enabled", from: null, to: "1" }]]);
  assert.equal((await ok.send()).body.changed, false);
  assert.equal(ok.f.state.auditLog.length, 1);

  const bad = await run({ auditFails: true });
  await assert.rejects(bad.send(), /audit insert failed/);
  assert.deepEqual(bad.f.state.setting, []);

  const plain = await run({}, "ADMIN");
  assert.equal((await plain.send()).statusCode, 403);
  assert.deepEqual(plain.f.state.setting, []);
});

const SELLER = { id: "s1", status: "ACTIVE", tier: "NEW", slug: "shop", suspendedReason: null, ownerUserId: "someone", members: [] };

test("suspending and reinstating keep the reason in the audit log", async () => {
  const f = fakeDb({ seller: [SELLER] });
  const { default: handler } = loadServer("src/pages/api/admin/market/sellers/[id]/index.ts", stubs(f.db, "ADMIN"));
  const patch = (body) => call(handler, { method: "PATCH", query: { id: "s1" }, body });
  assert.equal((await patch({ status: "SUSPENDED", suspendedReason: "Late orders, told a@b.com" })).statusCode, 200);
  assert.equal(f.state.seller[0].suspendedReason, "Late orders, told a@b.com");
  assert.equal((await patch({ status: "ACTIVE" })).statusCode, 200);
  assert.equal(f.state.seller[0].suspendedReason, null);
  assert.deepEqual(f.state.auditLog.map((a) => [a.action, a.metadata.reason]), [
    ["market.seller.suspended", "Late orders, told [redacted]"],
    ["market.seller.reinstated", "Late orders, told [redacted]"],
  ]);
  // A reason too long for the audit log is refused rather than cut short.
  assert.equal((await patch({ status: "SUSPENDED", suspendedReason: "x".repeat(501) })).statusCode, 400);
});

test("the first activation date is set once and kept", async () => {
  const f = fakeDb({ seller: [{ ...SELLER, status: "DRAFT", activatedAt: null }] });
  const { default: handler } = loadServer("src/pages/api/admin/market/sellers/[id]/index.ts", stubs(f.db, "SUPER_ADMIN"));
  const patch = (body) => call(handler, { method: "PATCH", query: { id: "s1" }, body });
  assert.equal((await patch({ tier: "TRUSTED" })).statusCode, 200);
  assert.equal(f.state.seller[0].activatedAt, null);
  await patch({ status: "ACTIVE" });
  assert.ok(f.state.seller[0].activatedAt instanceof Date);
  const first = new Date("2026-01-01T00:00:00Z");
  f.state.seller[0].activatedAt = first;
  await patch({ status: "SUSPENDED", suspendedReason: "Late orders" });
  await patch({ status: "ACTIVE" });
  assert.deepEqual(f.state.seller[0].activatedAt, first);
});

test("a seller change is undone when its audit entry fails", async () => {
  for (const [body, before] of [
    [{ status: "SUSPENDED", suspendedReason: "Late orders" }, SELLER],
    [{ status: "ACTIVE" }, { ...SELLER, status: "SUSPENDED", suspendedReason: "Late orders" }],
    [{ tier: "TOP" }, SELLER],
  ]) {
    const f = fakeDb({ seller: [before] }, { auditFails: true });
    const { default: handler } = loadServer("src/pages/api/admin/market/sellers/[id]/index.ts", stubs(f.db, "SUPER_ADMIN"));
    await assert.rejects(call(handler, { method: "PATCH", query: { id: "s1" }, body }), /audit insert failed/);
    assert.deepEqual(f.state.seller, [before]);
  }
});

const by = { actor: { id: "u1", email: "admin@example.test" }, ip: null };

test("publishing and signing are audited in the same transaction", async () => {
  const docs = (opts) => {
    const f = fakeDb({ marketDocument: [], marketDocumentAcceptance: [], seller: [SELLER] }, opts);
    const lib = loadServer("src/lib/market/documents.ts", { "@/lib/db": { db: f.db } });
    const body = "Title\n\nDRAFT, not counsel reviewed.";
    const doc = (version, status) => ({ id: "d" + version, kind: "SELLER_AGREEMENT", version, status, body, bodyHash: lib.hashDocumentBody(body) });
    f.state.marketDocument.push(doc(1, "PUBLISHED"), doc(2, "DRAFT"));
    const sign = (id) => lib.acceptSellerAgreement({ documentId: id, bodyHash: lib.hashDocumentBody(body), typedName: "Pat Doe", userId: "u1", sellerId: "s1", ip: null, userAgent: null }, by);
    return { f, lib, sign };
  };
  const ok = docs();
  await ok.lib.publishDocument("d2", by);
  assert.deepEqual(ok.f.state.marketDocument.map((d) => d.status), ["RETIRED", "PUBLISHED"]);
  // A second signature by the same person isn't recorded twice; the fake can't look up the compound key, so sign once.
  assert.equal((await ok.sign("d2")).created, true);
  assert.deepEqual(ok.f.state.auditLog.map((a) => a.action), ["market.document.published", "market.agreement.accepted"]);
  assert.deepEqual(ok.f.state.auditLog[0].metadata.retiredVersions, [1]);
  assert.equal(ok.f.state.auditLog[1].metadata.draftText, true);
  assert.ok(!JSON.stringify(ok.f.state.auditLog).includes("Pat Doe"));

  const bad = docs({ auditFails: true });
  await assert.rejects(bad.lib.publishDocument("d2", by), /audit insert failed/);
  assert.deepEqual(bad.f.state.marketDocument.map((d) => d.status), ["PUBLISHED", "DRAFT"]);
  await assert.rejects(bad.sign("d1"), /audit insert failed/);
  assert.deepEqual(bad.f.state.marketDocumentAcceptance, []);
  assert.equal(bad.f.state.seller[0].agreementAcceptedVersion, undefined);
});

test("terms: seller-funded commission gets a 400, and a version without its audit entry isn't kept", async () => {
  const body = { scope: "GLOBAL", takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM" };
  const setup = (opts) => {
    const f = fakeDb({ commercialTerms: [] }, opts);
    const { default: handler } = loadServer("src/pages/api/admin/market/terms/index.ts", stubs(f.db, "SUPER_ADMIN"));
    return { f, post: (over = {}) => call(handler, { method: "POST", body: { ...body, ...over } }) };
  };
  const ok = setup();
  const refused = await ok.post({ commissionFundedBy: "SELLER" });
  assert.deepEqual([refused.statusCode, refused.body.error], [400, "Seller-funded commission isn't available yet."]);
  assert.equal(ok.f.state.commercialTerms.length, 0);
  assert.equal((await ok.post()).statusCode, 201);
  assert.equal((await ok.post({ takeRateBps: 1400 })).statusCode, 201);
  assert.deepEqual(ok.f.state.auditLog.map((a) => a.action), ["market.terms.created", "market.terms.created", "market.terms.superseded"]);

  const bad = setup({ auditFails: true });
  await assert.rejects(bad.post(), /audit insert failed/);
  assert.deepEqual(bad.f.state.commercialTerms, []);
});

test("the commission check never says allowed for a code buyers can't use", async () => {
  const promo = { code: "SAVE", status: "ACTIVE", affiliateId: "a1", stripeCouponId: "co_1", maxUses: null, usedCount: 0, validFrom: new Date("2020-01-01"), validUntil: null, affiliate: { user: { name: "Pat" } } };
  const run = async (over, assignment = {}) => {
    const f = fakeDb({
      promoCode: [{ ...promo, ...over }],
      seller: [{ ...SELLER, displayName: "Shop", ownerUserId: "owner", stripeAccountId: null, members: [] }],
      affiliateAssignment: [{ id: "a1", status: "ACTIVE", userId: "pat", stripeConnectId: null, commissionRules: [{ type: "PERCENTAGE", rate: "0.05", pendingDays: 0 }], ...assignment }],
      commercialTerms: [],
    });
    const { default: handler } = loadServer("src/pages/api/admin/market/commission-check.ts", { ...stubs(f.writableDb, "ADMIN") });
    const res = await call(handler, { method: "POST", body: { code: "save", sellerId: "s1" } });
    return { ...res.body, audited: f.state.auditLog.map((a) => a.metadata.result) };
  };
  const good = await run({});
  assert.deepEqual([good.allowed, good.reason, good.audited], [true, null, ["allowed"]]);
  for (const over of [{ status: "INACTIVE" }, { status: "EXPIRED" }, { validUntil: new Date("2020-01-01") }, { maxUses: 5, usedCount: 5 }, { validFrom: new Date("2999-01-01") }, { stripeCouponId: null }]) {
    const r = await run(over);
    assert.deepEqual([r.allowed, r.reason, r.codeUsable, r.audited], [false, "CODE_NOT_USABLE", false, ["blocked"]], JSON.stringify(over));
  }
  // Belonging to the seller is the more useful answer when both are true.
  assert.equal((await run({ status: "INACTIVE" }, { userId: "owner" })).reason, "SELLER_OWNER");
});

test("the unlock variable is optional, and anything but 1 counts as unset", () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { NODE_ENV: "production", DATABASE_URL: "x", AUTH_SECRET: "x".repeat(32), CRON_SECRET: "x".repeat(16) });
    for (const [value, want] of [["1", "1"], [undefined, undefined], ["", undefined], ["0", undefined], ["true", undefined]]) {
      delete process.env.FNO_MARKET_PROD_UNLOCK;
      if (value !== undefined) process.env.FNO_MARKET_PROD_UNLOCK = value;
      assert.equal(loadServer("src/lib/env.ts", {}).env.FNO_MARKET_PROD_UNLOCK, want, String(value));
    }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("uploads are limited per person, before the file is read", async () => {
  const hits = [];
  let allowed = true, signedIn = true, parsed = 0;
  const { default: handler } = loadServer("src/pages/api/network/upload.ts", {
    ...stubs({}, "NONE"),
    "next-auth": { getServerSession: async () => (signedIn ? { user: { id: "u1" } } : null) },
    "@/lib/rate-limit": { checkRateLimit: async (...a) => { hits.push(a); return { allowed }; } },
    "@/lib/upload": { uploadToR2: async () => "https://example.test/a.jpg" },
    formidable: { IncomingForm: class { async parse() { parsed += 1; return [{}, {}]; } } },
  });
  assert.equal((await call(handler, { method: "POST" })).statusCode, 400);
  assert.deepEqual([hits, parsed], [[["network-upload:u1", 60, 3_600_000]], 1]);
  allowed = false;
  assert.deepEqual([(await call(handler, { method: "POST" })).statusCode, parsed], [429, 1]);
  signedIn = false;
  assert.deepEqual([(await call(handler, { method: "POST" })).statusCode, hits.length], [401, 2]);
});

test("a listing's reviews are limited per address, before the database is asked", async () => {
  const hits = [];
  let allowed = true, loaded = 0;
  const { default: handler } = loadServer("src/pages/api/market/listings/[id]/reviews.ts", {
    ...stubs({}, "NONE"),
    "@/lib/rate-limit": { checkRateLimit: async (...a) => { hits.push(a); return { allowed }; }, getClientIp: () => "9.9.9.9" },
    "@/lib/market/gate": { requireMarketApi: async () => true },
    "@/lib/market/storefront": { showTestSellers: async () => false },
    "@/lib/market/reviews": { loadListingReviews: async () => { loaded += 1; return { reviews: [] }; } },
    "@/lib/market/case-api": { pageParam: () => 1 },
  });
  const get = () => call(handler, { method: "GET", query: { id: "soy" } });
  assert.equal((await get()).statusCode, 200);
  assert.deepEqual(hits, [["market-reviews:9.9.9.9", 60, 60_000]]);
  allowed = false;
  assert.deepEqual([(await get()).statusCode, loaded], [429, 1]);
});
