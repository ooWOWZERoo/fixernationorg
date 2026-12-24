// Real-SQL check of src/lib/analytics/store.ts against a scratch Postgres.
// See README.md in this folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const WT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const require = createRequire(WT + "/package.json");
const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const store = await import(WT + "/src/lib/analytics/store.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");

// This file DROPS the public schema of the database it connects to. It only
// runs against a throwaway database on this machine.
const url = process.env.ANALYTICS_SCRATCH_DB_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  throw new Error("Set ANALYTICS_SCRATCH_DB_URL to a throwaway local Postgres (127.0.0.1 or localhost). Refusing to run.");
}
const pool = new Pool({ connectionString: url });
const db = new PrismaClient({ adapter: new PrismaPg(pool), log: ["error"] });

const cfg = (o = {}) => parseConfig({ enabled: true, ...o });
const T0 = new Date("2027-01-05T15:00:00.000Z");
const at = (ms) => new Date(T0.getTime() + ms);
const campaign = { source: null, medium: null, campaign: null, content: null, term: null, refCode: null, promoCode: null };
const ctx = (o = {}) => ({
  now: T0, visitorCookie: null, sessionCookie: null, userId: null, authState: "guest",
  deviceCategory: "desktop", browser: "Chrome", os: "macOS", language: "en", screenSize: "large",
  country: "US", region: "NY", referrerHost: "google.com", campaign, channel: "organic_search", ...o,
});
let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const ev = (name, path = "/", props = {}) => ({ id: uuid(), name, path, props });

before(async () => {
  await db.$executeRawUnsafe(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await db.$executeRawUnsafe(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY)`);
  await db.$executeRawUnsafe(`CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE "CronJob" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "status" TEXT, "lastRunAt" TIMESTAMP(3), "errorMessage" TEXT)`);
  const dirs = fs.readdirSync(WT + "/prisma/migrations").filter((d) => /^\d+_analytics_/.test(d)).sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(WT + "/prisma/migrations/" + dir + "/migration.sql", "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }
  await db.$executeRawUnsafe(`INSERT INTO "User" VALUES ('user-1')`);
});
after(async () => { await db.$disconnect(); await pool.end(); });

test("migrations created the seven analytics tables", async () => {
  const rows = await db.$queryRaw`SELECT table_name::text AS table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'Analytics%' ORDER BY 1`;
  assert.equal(rows.length, 7);
});

test("first request creates a visitor and a session", async () => {
  const r = await store.ingest(db, cfg(), { ctx: ctx(), path: "/", heartbeat: false, events: [ev("page_view", "/")] });
  assert.equal(r.newSession, true);
  assert.equal(r.newVisitor, true);
  assert.equal(r.stored, 1);
  const [s] = await db.$queryRaw`SELECT "pageCount","landingPath","channel","region","isNewVisitor" FROM "AnalyticsSession" WHERE id=${r.sessionId}`;
  assert.equal(s.pageCount, 1); assert.equal(s.landingPath, "/"); assert.equal(s.channel, "organic_search");
  assert.equal(s.region, "NY"); assert.equal(s.isNewVisitor, true);
});

test("same cookies continue the session; resent events are not counted twice", async () => {
  const first = await store.ingest(db, cfg(), { ctx: ctx({ now: at(0) }), path: "/a", heartbeat: false, events: [ev("page_view", "/a")] });
  const e2 = ev("page_view", "/b");
  const second = await store.ingest(db, cfg(), { ctx: ctx({ now: at(60_000), visitorCookie: first.visitorId, sessionCookie: first.sessionId }), path: "/b", heartbeat: false, events: [e2] });
  assert.equal(second.newSession, false);
  assert.equal(second.sessionId, first.sessionId);
  const resend = await store.ingest(db, cfg(), { ctx: ctx({ now: at(61_000), visitorCookie: first.visitorId, sessionCookie: first.sessionId }), path: "/b", heartbeat: false, events: [e2] });
  assert.equal(resend.stored, 0);
  const [s] = await db.$queryRaw`SELECT "pageCount","exitPath" FROM "AnalyticsSession" WHERE id=${first.sessionId}`;
  assert.equal(s.pageCount, 2);
  assert.equal(s.exitPath, "/b");
});

test("a session cookie belonging to another visitor is not accepted", async () => {
  const a = await store.ingest(db, cfg(), { ctx: ctx({ now: at(0) }), path: "/", heartbeat: true, events: [] });
  const b = await store.ingest(db, cfg(), { ctx: ctx({ now: at(1000), visitorCookie: uuid(), sessionCookie: a.sessionId }), path: "/", heartbeat: true, events: [] });
  assert.equal(b.newSession, true);
  assert.notEqual(b.sessionId, a.sessionId);
});

test("after 30 minutes idle the same visitor gets a new session, and is no longer new", async () => {
  const a = await store.ingest(db, cfg(), { ctx: ctx({ now: at(0) }), path: "/", heartbeat: false, events: [ev("page_view")] });
  const b = await store.ingest(db, cfg(), { ctx: ctx({ now: at(31 * 60_000), visitorCookie: a.visitorId, sessionCookie: a.sessionId }), path: "/", heartbeat: false, events: [ev("page_view")] });
  assert.equal(b.newSession, true);
  assert.equal(b.newVisitor, false);
  assert.equal(b.visitorId, a.visitorId);
  const [s] = await db.$queryRaw`SELECT "isNewVisitor" FROM "AnalyticsSession" WHERE id=${b.sessionId}`;
  assert.equal(s.isNewVisitor, false);
});

test("heartbeats keep a session alive past 30 minutes of reading", async () => {
  const a = await store.ingest(db, cfg(), { ctx: ctx({ now: at(0) }), path: "/read", heartbeat: false, events: [ev("page_view", "/read")] });
  let last = a;
  for (let m = 1; m <= 40; m += 1) {
    last = await store.ingest(db, cfg(), { ctx: ctx({ now: at(m * 60_000), visitorCookie: a.visitorId, sessionCookie: a.sessionId }), path: "/read", heartbeat: true, events: [] });
  }
  assert.equal(last.sessionId, a.sessionId);
  assert.equal(last.newSession, false);
});

test("live count: active window, two tabs in one session count once, expiry", async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AnalyticsPresence","AnalyticsPresenceMinute","AnalyticsEvent","AnalyticsSession","AnalyticsVisitor" CASCADE`);
  const base = new Date("2027-02-01T12:00:00.000Z");
  const t = (s) => new Date(base.getTime() + s * 1000);
  const v1 = await store.ingest(db, cfg(), { ctx: ctx({ now: t(0), authState: "guest", region: "NY" }), path: "/home", heartbeat: true, events: [] });
  // second tab, same cookies, different page
  await store.ingest(db, cfg(), { ctx: ctx({ now: t(10), visitorCookie: v1.visitorId, sessionCookie: v1.sessionId }), path: "/blog", heartbeat: true, events: [] });
  const v2 = await store.ingest(db, cfg(), { ctx: ctx({ now: t(20), authState: "member", region: "NY" }), path: "/dashboard", heartbeat: true, events: [] });
  const live = await store.liveSummary(db, cfg(), t(30));
  assert.equal(live.active, 2);
  assert.equal(live.guests, 1);
  assert.equal(live.members, 1);
  assert.equal(live.newSessionsLast5Min, 2);
  assert.equal(live.trend.length, 30);
  assert.equal(live.trend.at(-1).count, 2);
  // 89s after v1's last heartbeat (t10): still live. 91s: gone.
  assert.equal((await store.liveCount(db, cfg(), t(10 + 89))).active, 2 - 0 - (10 + 89 - 20 > 90 ? 1 : 0));
  const later = await store.liveCount(db, cfg(), t(10 + 91));
  assert.equal(later.guests, 0);
  assert.equal(later.members, 1);
  const much = await store.liveCount(db, cfg(), t(20 + 91));
  assert.equal(much.active, 0);
  void v2;
});

test("presence is not created by leaving events, and no row per heartbeat piles up", async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AnalyticsPresence","AnalyticsPresenceMinute","AnalyticsEvent","AnalyticsSession","AnalyticsVisitor" CASCADE`);
  const r = await store.ingest(db, cfg(), { ctx: ctx(), path: "/x", heartbeat: false, events: [ev("page_engagement", "/x", { ms: 5000 })] });
  assert.equal((await db.$queryRaw`SELECT count(*)::int n FROM "AnalyticsPresence"`)[0].n, 0);
  for (let i = 0; i < 6; i += 1) {
    await store.ingest(db, cfg(), { ctx: ctx({ now: at(i * 30_000), visitorCookie: r.visitorId, sessionCookie: r.sessionId }), path: "/x", heartbeat: true, events: [] });
  }
  assert.equal((await db.$queryRaw`SELECT count(*)::int n FROM "AnalyticsPresence"`)[0].n, 1);
  assert.equal((await db.$queryRaw`SELECT count(*)::int n FROM "AnalyticsEvent"`)[0].n, 1, "heartbeats are not stored as events");
  const [s] = await db.$queryRaw`SELECT "engagedMs" FROM "AnalyticsSession" WHERE id=${r.sessionId}`;
  assert.equal(s.engagedMs, 5000);
});

test("signing in links the visitor to the user without starting a new session", async () => {
  const a = await store.ingest(db, cfg(), { ctx: ctx(), path: "/", heartbeat: false, events: [ev("page_view")] });
  const b = await store.ingest(db, cfg(), { ctx: ctx({ now: at(5000), visitorCookie: a.visitorId, sessionCookie: a.sessionId, userId: "user-1", authState: "member" }), path: "/dashboard", heartbeat: true, events: [] });
  assert.equal(b.sessionId, a.sessionId);
  const [v] = await db.$queryRaw`SELECT "userId" FROM "AnalyticsVisitor" WHERE id=${a.visitorId}`;
  assert.equal(v.userId, "user-1");
  const [s] = await db.$queryRaw`SELECT "authState" FROM "AnalyticsSession" WHERE id=${a.sessionId}`;
  assert.equal(s.authState, "member");
  // deleting the user clears the link and keeps the visitor
  await db.$executeRawUnsafe(`DELETE FROM "User" WHERE id='user-1'`);
  const [v2] = await db.$queryRaw`SELECT "userId" FROM "AnalyticsVisitor" WHERE id=${a.visitorId}`;
  assert.equal(v2.userId, null);
});

test("settings round trip and cache", async () => {
  store.clearConfigCache();
  assert.equal((await store.loadConfig(db)).enabled, false);
  await store.saveConfig(db, { enabled: "true", expectedDailyVisitors: "45" });
  const c = await store.loadConfig(db);
  assert.equal(c.enabled, true);
  assert.equal(c.expectedDailyVisitors, 45);
});

test("health reports last event, failures and freshness", async () => {
  await store.recordFailure(db, "ingest", "boom", T0);
  const h = await store.health(db, cfg(), at(60_000));
  assert.equal(h.failuresLast24h, 1);
  assert.ok(h.lastEventAt);
  assert.equal(h.lastFailure.kind, "ingest");
  assert.equal(store.freshnessLevel(true, new Date(T0), at(60 * 60_000), 144), "ok");
  assert.equal(store.freshnessLevel(true, new Date(T0), at(200 * 60_000), 144), "watch");
  assert.equal(store.freshnessLevel(false, null, T0, 144), "off");
});

test("purge removes expired rows in the right order and keeps recent ones", async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AnalyticsPresence","AnalyticsPresenceMinute","AnalyticsEvent","AnalyticsSession","AnalyticsVisitor","AnalyticsIngestFailure" CASCADE`);
  const now = new Date("2027-06-01T00:00:00.000Z");
  const old = new Date(now.getTime() - 100 * 86400_000); // past 90d event retention, within 395d session retention
  const ancient = new Date(now.getTime() - 400 * 86400_000);
  const oldRun = await store.ingest(db, cfg(), { ctx: ctx({ now: old }), path: "/", heartbeat: true, events: [ev("page_view")] });
  const ancientRun = await store.ingest(db, cfg(), { ctx: ctx({ now: ancient }), path: "/", heartbeat: true, events: [ev("page_view")] });
  const fresh = await store.ingest(db, cfg(), { ctx: ctx({ now }), path: "/", heartbeat: true, events: [ev("page_view")] });
  const res = await store.purgeExpired(db, cfg(), now);
  assert.equal(res.events, 2);
  assert.equal(res.sessions, 1);
  assert.equal(res.visitors, 1);
  assert.ok(res.presence >= 2);
  const sessions = await db.$queryRaw`SELECT id FROM "AnalyticsSession"`;
  assert.deepEqual(sessions.map((s) => s.id).sort(), [oldRun.sessionId, fresh.sessionId].sort());
  assert.ok(!sessions.find((s) => s.id === ancientRun.sessionId));
  assert.equal((await db.$queryRaw`SELECT count(*)::int n FROM "AnalyticsEvent"`)[0].n, 1);
});

test("small regions are grouped, not shown alone", () => {
  const { rows, grouped } = store.groupSmallCells([{ label: "NY", count: 5 }, { label: "VT", count: 1 }, { label: "WY", count: 2 }], 3);
  assert.deepEqual(rows, [{ label: "NY", count: 5 }, { label: "Other", count: 3 }]);
  assert.equal(grouped, true);
});

// ── IP address and city (optional, Super Admin switch) ──────────────────────
test("a visit stores no IP address or city unless the context carries one", async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AnalyticsPresence","AnalyticsPresenceMinute","AnalyticsEvent","AnalyticsSession","AnalyticsVisitor","AnalyticsIngestFailure" CASCADE`);
  const r = await store.ingest(db, cfg(), { ctx: ctx(), path: "/", heartbeat: false, events: [ev("page_view", "/")] });
  const row = (await db.$queryRaw`SELECT "ipAddress", "city" FROM "AnalyticsSession" WHERE id = ${r.sessionId}`)[0];
  assert.equal(row.ipAddress, null);
  assert.equal(row.city, null);
});

test("a visit stores the IP address and city it was given, on the visit record only", async () => {
  const r = await store.ingest(db, cfg(), { ctx: ctx({ ip: "203.0.113.5", city: "New York" }), path: "/", heartbeat: false, events: [ev("page_view", "/")] });
  const row = (await db.$queryRaw`SELECT "ipAddress", "city" FROM "AnalyticsSession" WHERE id = ${r.sessionId}`)[0];
  assert.equal(row.ipAddress, "203.0.113.5");
  assert.equal(row.city, "New York");
  const visitorCols = await db.$queryRaw`SELECT column_name::text AS c FROM information_schema.columns WHERE table_name = 'AnalyticsVisitor' AND column_name IN ('ipAddress','city')`;
  assert.equal(visitorCols.length, 0, "the visitor row never holds an address");
});

test("cleanup erases IP addresses after the retention days but keeps the visit", async () => {
  await db.$executeRawUnsafe(`TRUNCATE "AnalyticsPresence","AnalyticsPresenceMinute","AnalyticsEvent","AnalyticsSession","AnalyticsVisitor","AnalyticsIngestFailure" CASCADE`);
  const now = new Date("2027-06-01T00:00:00.000Z");
  const day = 86400_000;
  const old = await store.ingest(db, cfg(), { ctx: ctx({ now: new Date(now.getTime() - 40 * day), ip: "203.0.113.5", city: "Albany" }), path: "/", heartbeat: false, events: [ev("page_view")] });
  const fresh = await store.ingest(db, cfg(), { ctx: ctx({ now: new Date(now.getTime() - 5 * day), ip: "198.51.100.7", city: "Buffalo" }), path: "/", heartbeat: false, events: [ev("page_view")] });
  const res = await store.purgeExpired(db, cfg({ ipRetentionDays: 30 }), now);
  assert.equal(res.ips, 1);
  const oldRow = (await db.$queryRaw`SELECT "ipAddress", "city", "landingPath" FROM "AnalyticsSession" WHERE id = ${old.sessionId}`)[0];
  const freshRow = (await db.$queryRaw`SELECT "ipAddress", "city" FROM "AnalyticsSession" WHERE id = ${fresh.sessionId}`)[0];
  assert.equal(oldRow.ipAddress, null);
  assert.equal(oldRow.city, null);
  assert.equal(oldRow.landingPath, "/", "the visit itself stays");
  assert.equal(freshRow.ipAddress, "198.51.100.7");
  assert.equal(freshRow.city, "Buffalo");
});

test("recentVisits lists the newest first with address and city", async () => {
  const rows = await store.recentVisits(db, 10);
  assert.ok(rows.length >= 2);
  assert.ok(rows[0].startedAt >= rows[1].startedAt);
  assert.equal(rows[0].ipAddress, "198.51.100.7");
  assert.equal(rows[1].ipAddress, null, "an erased address shows as empty");
  assert.equal((await store.recentVisits(db, 1)).length, 1);
});
