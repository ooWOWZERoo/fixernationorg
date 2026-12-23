// Real-SQL check of src/lib/analytics/reports.ts and rollup.ts. See README.md.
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
const reports = await import(WT + "/src/lib/analytics/reports.ts");
const rollup = await import(WT + "/src/lib/analytics/rollup.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");
const { resolveRange, previousPeriod } = await import(WT + "/src/lib/analytics/ranges.ts");

// This file DROPS the public schema of the database it connects to. It only
// runs against a throwaway database on this machine.
const url = process.env.ANALYTICS_SCRATCH_DB_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  throw new Error("Set ANALYTICS_SCRATCH_DB_URL to a throwaway local Postgres (127.0.0.1 or localhost). Refusing to run.");
}
const pool = new Pool({ connectionString: url });
const db = new PrismaClient({ adapter: new PrismaPg(pool), log: ["error"] });

const cfg = (o = {}) => parseConfig({ enabled: true, ...o });
const NOW = new Date("2027-03-20T16:00:00Z"); // noon in New York
const campaign = (o = {}) => ({ source: null, medium: null, campaign: null, content: null, term: null, refCode: null, promoCode: null, ...o });
let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const vis = {};
const sess = {};

/** One visit: pages are viewed in order inside a single batch, like a fast click-through. */
async function visit({ at, who, channel = "direct", region = "NY", country = "US", device = "desktop", auth = "guest", pages = ["/"], engagedMs = 0, camp = {}, extra = [], ref = null, beat = false }) {
  const events = pages.map((p) => ({ id: uuid(), name: "page_view", path: p.split("|")[0], props: p.includes("|") ? { content: p.split("|")[1] } : {} }));
  if (engagedMs) events.push({ id: uuid(), name: "page_engagement", path: pages[0].split("|")[0], props: { ms: engagedMs } });
  events.push(...extra);
  const r = await store.ingest(db, cfg(), {
    ctx: {
      now: new Date(at), visitorCookie: vis[who] ?? null, sessionCookie: null, userId: null, authState: auth, deviceCategory: device, browser: "Chrome", os: "macOS",
      language: "en", screenSize: "large", country, region, referrerHost: ref, campaign: campaign(camp), channel,
    },
    path: pages[0].split("|")[0], heartbeat: beat, events,
  });
  vis[who] = r.visitorId; sess[at + who] = r.sessionId;
  return r;
}

before(async () => {
  await db.$executeRawUnsafe(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await db.$executeRawUnsafe(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TYPE "MembershipSource" AS ENUM ('STRIPE','GIFT_CODE','MANUAL_GRANT')`);
  await db.$executeRawUnsafe(`CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING','ACTIVE','PAST_DUE','CANCELED','INCOMPLETE')`);
  await db.$executeRawUnsafe(`CREATE TABLE "UserMembership" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "source" "MembershipSource" NOT NULL, "status" "SubscriptionStatus" NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TABLE "Contact" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TYPE "ContactConsentTopic" AS ENUM ('NEWSLETTERS','CAMPAIGNS')`);
  await db.$executeRawUnsafe(`CREATE TABLE "ContactConsent" ("id" TEXT PRIMARY KEY, "contactId" TEXT NOT NULL, "topic" "ContactConsentTopic" NOT NULL, "optedIn" BOOLEAN NOT NULL, "optedInAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE "CronJob" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "status" TEXT, "lastRunAt" TIMESTAMP(3), "errorMessage" TEXT)`);
  const dirs = fs.readdirSync(WT + "/prisma/migrations").filter((d) => /^\d+_analytics_/.test(d)).sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(WT + "/prisma/migrations/" + dir + "/migration.sql", "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }

  // Collection starts on Mar 12 (New York). Nothing before it.
  // Mar 12: a (new, search, mobile, TX), b (new, email, desktop, NY)
  await visit({ at: "2027-03-12T15:00:00Z", who: "a", channel: "organic_search", region: "TX", device: "mobile", pages: ["/", "/blog/[slug]|five-habits"], engagedMs: 40_000, ref: "google.com" });
  await visit({ at: "2027-03-12T16:00:00Z", who: "b", channel: "email", pages: ["/join"], engagedMs: 4_000, camp: { source: "newsletter", medium: "email", campaign: "spring" } });
  // Mar 13: a returns (returning), c new affiliate-referred in NY
  await visit({ at: "2027-03-13T15:00:00Z", who: "a", channel: "direct", region: "TX", device: "mobile", pages: ["/join"], engagedMs: 12_000 });
  await visit({ at: "2027-03-13T17:00:00Z", who: "c", channel: "affiliate", pages: ["/", "/join"], camp: { refCode: "AB12CD" }, auth: "member" });
  // Mar 14 is spring-forward in New York. 04:30Z is still Mar 13 locally (23:30). 05:30Z is Mar 14 (00:30).
  await visit({ at: "2027-03-14T04:30:00Z", who: "d", channel: "direct", region: "CA", pages: ["/about"], engagedMs: 2_000 });
  await visit({ at: "2027-03-14T05:30:00Z", who: "e", channel: "direct", region: "CA", pages: ["/about"], engagedMs: 2_000 });
  // Mar 15: nothing (a real zero). Mar 16: b returns twice in one day, e new in a tiny state.
  await visit({ at: "2027-03-16T14:00:00Z", who: "b", channel: "email", pages: ["/blog/[slug]|five-habits", "/blog/[slug]|calm-mornings"], engagedMs: 90_000, device: "tablet",
    extra: [
      { id: uuid(), name: "scroll_depth", path: "/blog/[slug]", props: { depth: 25, content: "five-habits" } },
      { id: uuid(), name: "scroll_depth", path: "/blog/[slug]", props: { depth: 50, content: "five-habits" } },
      { id: uuid(), name: "cta_click", path: "/blog/[slug]", props: { name: "join-now", content: "five-habits" } },
      { id: uuid(), name: "file_download", path: "/blog/[slug]", props: { ext: "pdf", file: "guide.pdf", content: "five-habits" } },
      { id: uuid(), name: "web_vitals", path: "/blog/[slug]", props: { lcp: 1800, inp: 120, cls: 30, content: "five-habits" } },
    ] });
  await visit({ at: "2027-03-16T20:00:00Z", who: "b", channel: "email", pages: ["/join"] });
  await visit({ at: "2027-03-16T21:00:00Z", who: "f", channel: "organic_social", region: "VT", ref: "facebook.com", pages: ["/"], extra: [{ id: uuid(), name: "page_not_found", path: "/404", props: {} }] });
  await visit({ at: "2027-03-17T15:00:00Z", who: "g", channel: "paid_search", region: "NY", pages: ["/"], extra: [{ id: uuid(), name: "web_vitals", path: "/", props: { lcp: 3000, inp: 300, cls: 100 } }, { id: uuid(), name: "web_vitals", path: "/", props: { lcp: 1000, cls: 0 } }] });

  // Business tables. Two of the people are test accounts and must not be counted.
  const T = (d) => d + "T15:00:00Z";
  await db.$executeRawUnsafe(`INSERT INTO "User" VALUES ('u1','jane@example.com','${T("2027-03-13")}'),('u2','sam@example.com','${T("2027-03-16")}'),('u3','qa-member@fixernation.org','${T("2027-03-16")}'),('u4','member@fixernation-preview.test','${T("2027-03-16")}'),('u5','old@example.com','2027-01-02T15:00:00Z')`);
  await db.$executeRawUnsafe(`INSERT INTO "UserMembership" VALUES ('m1','u1','STRIPE','ACTIVE','${T("2027-03-14")}'),('m2','u2','STRIPE','INCOMPLETE','${T("2027-03-16")}'),('m3','u2','GIFT_CODE','ACTIVE','${T("2027-03-16")}'),('m4','u3','STRIPE','ACTIVE','${T("2027-03-16")}'),('m5','u5','STRIPE','TRIALING','2027-01-02T15:00:00Z')`);
  await db.$executeRawUnsafe(`INSERT INTO "Contact" VALUES ('c1','a@example.com'),('c2','qa-x@fixernation.org'),('c3','b@example.com')`);
  await db.$executeRawUnsafe(`INSERT INTO "ContactConsent" VALUES ('x1','c1','NEWSLETTERS',true,'${T("2027-03-15")}','${T("2027-03-15")}'),('x2','c2','NEWSLETTERS',true,'${T("2027-03-15")}','${T("2027-03-15")}'),('x3','c3','CAMPAIGNS',true,'${T("2027-03-15")}','${T("2027-03-15")}'),('x4','c3','NEWSLETTERS',false,null,'${T("2027-03-15")}')`);
});
after(async () => { await db.$disconnect(); await pool.end(); });

const range = { from: "2027-03-10", to: "2027-03-20" };

test("overview totals match what was put in", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, {}, NOW);
  const k = r.kpis;
  assert.equal(k.sessions.current.value, 10);
  assert.equal(k.visitors.current.value, 7); // a b c d e f g
  assert.equal(k.newVisitors.current.value, 7);
  assert.equal(k.returningVisitors.current.value, 0);
  assert.equal(k.pageViews.current.value, 13);
  assert.equal(r.info.availability, "partial");
  assert.ok(r.notes.some((x) => x.includes("2027-03-12")));
});

test("new versus returning is decided per visitor over the range", async () => {
  const r = await reports.overviewReport(db, cfg(), { from: "2027-03-13", to: "2027-03-20" }, null, {}, NOW);
  assert.equal(r.kpis.visitors.current.value, 7); // a b c d e f g all have a visit from Mar 13 on
  assert.equal(r.kpis.newVisitors.current.value, 5, "c d e f g were first seen in this range");
  assert.equal(r.kpis.returningVisitors.current.value, 2, "a and b were first seen on Mar 12, before this range");
});

test("a day before collection is unavailable, a quiet day inside collection is a real zero", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, {}, NOW);
  const byDay = Object.fromEntries(r.series.map((p) => [p.day, p.sessions]));
  assert.equal(byDay["2027-03-10"], null);
  assert.equal(byDay["2027-03-11"], null);
  assert.equal(byDay["2027-03-15"], 0);
  assert.equal(byDay["2027-03-12"], 2);
});

test("day boundaries follow the New York clock across the spring-forward night", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, {}, NOW);
  const byDay = Object.fromEntries(r.series.map((p) => [p.day, p.sessions]));
  assert.equal(byDay["2027-03-13"], 3, "two Mar 13 visits plus the 23:30 one");
  assert.equal(byDay["2027-03-14"], 1);
});

test("engaged, bounce and averages", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, {}, NOW);
  // engaged = engagedMs >= 10s or 2+ pages: a(Mar12 yes), b(Mar12 no), a(Mar13 yes 12s), c(2 pages yes), d no, e no, b(Mar16 yes), b(Mar16 later no), f no, g no
  assert.equal(r.kpis.engagedRate.current.value, 0.4);
  assert.equal(r.kpis.bounceRate.current.value, 0.6);
  assert.equal(r.kpis.pagesPerSession.current.value, 1.3);
});

test("filters narrow the visit numbers and switch business counts off", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, { channel: "email" }, NOW);
  assert.equal(r.kpis.sessions.current.value, 3);
  assert.equal(r.kpis.visitors.current.value, 1);
  assert.equal(r.kpis.registrations.current.state, "unavailable");
  assert.ok(r.notes.some((x) => x.includes("not filtered")));
  const m = await reports.overviewReport(db, cfg(), range, null, { device: "mobile", region: "TX" }, NOW);
  assert.equal(m.kpis.sessions.current.value, 2);
  const none = await reports.overviewReport(db, cfg(), range, null, { channel: "paid_social" }, NOW);
  assert.equal(none.kpis.sessions.current.value, 0);
  assert.equal(none.kpis.sessions.current.state, "zero");
  assert.equal(none.kpis.pagesPerSession.current.state, "unavailable", "a rate with no visits is not 0");
});

test("business counts come from the member tables and leave out test accounts", async () => {
  const r = await reports.overviewReport(db, cfg(), range, null, {}, NOW);
  assert.equal(r.kpis.registrations.current.value, 2); // jane, sam (qa and preview accounts excluded)
  assert.equal(r.kpis.newsletter.current.value, 1); // c1 only
  assert.equal(r.kpis.newMemberships.current.value, 1); // m1 only: m2 incomplete, m3 gift, m4 test account
  assert.equal(r.kpis.conversionRate.current.value, (1 / 7) * 100);
});

test("comparison with the previous period, including no base to compare against", async () => {
  const cur = { from: "2027-03-16", to: "2027-03-20" };
  const r = await reports.overviewReport(db, cfg(), cur, previousPeriod(cur), {}, NOW);
  assert.equal(r.kpis.sessions.current.value, 4);
  assert.equal(r.kpis.sessions.previous.value, 6); // Mar 11 to 15
  assert.equal(r.kpis.sessions.changeAbs, -2);
  assert.ok(Math.abs(r.kpis.sessions.changePct - -33.333) < 0.01);
  // a period entirely before collection
  const before = await reports.overviewReport(db, cfg(), { from: "2027-03-12", to: "2027-03-14" }, { from: "2027-03-09", to: "2027-03-11" }, {}, NOW);
  assert.equal(before.kpis.sessions.previous.state, "unavailable");
  assert.equal(before.kpis.sessions.changePct, null);
});

test("same period last year is unavailable when there is no history", async () => {
  const r = await reports.overviewReport(db, cfg(), resolveRange("last7", "America/New_York", NOW), { from: "2026-03-14", to: "2026-03-20" }, {}, NOW);
  assert.equal(r.compareInfo.availability, "none");
  assert.equal(r.kpis.visitors.previous.state, "unavailable");
});

test("daily summaries reconcile exactly with the visit records", async () => {
  const res = await rollup.runRollup(db, cfg(), NOW);
  assert.ok(res.days >= 9);
  const live = await reports.totalsFor(db, { from: "2027-03-12", to: "2027-03-20" }, "America/New_York", {}, { source: "live" });
  const summed = await reports.totalsFor(db, { from: "2027-03-12", to: "2027-03-20" }, "America/New_York", {}, { source: "summary" });
  for (const k of ["sessions", "pageViews", "engagedSessions", "engagedMs", "durationMs", "signedInSessions"]) assert.equal(summed[k], live[k], k);
  assert.equal(summed.visitorsApproximate, true);
  assert.ok(summed.visitors >= live.visitors, "adding up days can only overcount repeat visitors");
  // never writes a day before collection began
  const first = await db.$queryRawUnsafe(`SELECT to_char(min("date"),'YYYY-MM-DD') AS d FROM "AnalyticsDailySummary"`);
  assert.equal(first[0].d, "2027-03-12");
});

test("rollup is safe to repeat and rebuilds when the timezone changes", async () => {
  const before = (await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "AnalyticsDailySummary"`))[0].n;
  await rollup.runRollup(db, cfg(), NOW);
  assert.equal((await db.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "AnalyticsDailySummary"`))[0].n, before);
  await rollup.runRollup(db, cfg({ reportingTimezone: "UTC" }), NOW);
  const tzs = await db.$queryRawUnsafe(`SELECT DISTINCT "timezone" FROM "AnalyticsDailySummary"`);
  assert.deepEqual(tzs.map((t) => t.timezone), ["UTC"]);
  await rollup.runRollup(db, cfg(), NOW);
  const back = await db.$queryRawUnsafe(`SELECT DISTINCT "timezone" FROM "AnalyticsDailySummary"`);
  assert.deepEqual(back.map((t) => t.timezone), ["America/New_York"]);
});

test("old ranges fall back to daily totals, and refuse filters instead of guessing", async () => {
  const cov = await reports.loadCoverage(db, cfg(), new Date("2028-06-01T16:00:00Z")); // visits from Mar 2027 are now past retention
  const info = reports.rangeInfo({ from: "2027-03-12", to: "2027-03-20" }, cov, false);
  assert.equal(info.source, "summary");
  const filtered = reports.rangeInfo({ from: "2027-03-12", to: "2027-03-20" }, cov, true);
  assert.equal(filtered.availability, "none");
  assert.match(filtered.note, /filters cannot be applied/);
});

test("acquisition: last touch by channel with comparison, first touch by visitor", async () => {
  const cur = { from: "2027-03-14", to: "2027-03-20" };
  const r = await reports.acquisitionReport(db, cfg(), cur, previousPeriod(cur), {}, NOW);
  const ch = Object.fromEntries(r.channels.map((x) => [x.key, x]));
  assert.equal(ch.email.sessions, 2);
  assert.equal(ch.email.previousSessions, 1); // Mar 7 to 13: b on Mar 12
  assert.equal(ch.paid_search.sessions, 1);
  assert.equal(r.campaigns.length, 0, "no campaign visits in this window");
  const all = await reports.acquisitionReport(db, cfg(), range, null, {}, NOW);
  assert.equal(all.campaigns[0].key, "spring");
  assert.equal(all.affiliates[0].key, "AB12CD");
  assert.equal(all.referrers.map((x) => x.key).sort().join(), "facebook.com,google.com");
  const ft = Object.fromEntries(all.firstTouchChannels.map((x) => [x.key, x.visitors]));
  assert.equal(ft.organic_search, 1); assert.equal(ft.email, 1); assert.equal(ft.affiliate, 1);
  assert.equal(all.firstTouchChannels.reduce((n, x) => n + x.visitors, 0), 7);
});

test("pages: views by article, engagement, scroll, clicks, vitals and navigation order", async () => {
  const r = await reports.pagesReport(db, cfg(), range, {}, NOW);
  const find = (path, content = null) => r.pages.find((p) => p.path === path && p.content === content);
  const five = find("/blog/[slug]", "five-habits");
  assert.equal(five.views, 2); // a on Mar 12, b on Mar 16
  assert.equal(five.visitors, 2);
  assert.equal(five.scroll25, 1); assert.equal(five.scroll50, 1); assert.equal(five.scroll75, 0);
  assert.equal(five.ctaClicks, 1); assert.equal(five.downloads, 1);
  assert.equal(five.lcpP75, 1800); assert.equal(five.inpP75, 120); assert.equal(five.clsP75, 0.03); assert.equal(five.vitalsSamples, 1);
  assert.equal(find("/blog/[slug]", "calm-mornings").views, 1);
  const home = find("/");
  assert.equal(home.views, 4); // a, c, f, g
  assert.equal(home.vitalsSamples, 2);
  assert.equal(home.lcpP75, 2500, "75th percentile of 1000 and 3000, a field figure not a lab one");
  assert.equal(home.inpP75, 300, "only one sample had INP");
  assert.equal(home.entrances, 4); // visits that landed on "/": a, c, f, g
  assert.equal(r.notFound.count, 1);
  // same-batch page views keep their order: "/" then "/blog/[slug]" for a, "/" then "/join" for c
  const p = Object.fromEntries(r.paths.map((x) => [x.from + ">" + x.to, x.count]));
  assert.equal(p["/>/join"], 1);
  assert.equal(p["/>/blog/[slug]"], 1);
  assert.equal(p["/blog/[slug]>/blog/[slug]"], undefined, "same template is not a step");
  assert.equal(r.clicks.find((c) => c.name === "cta_click").detail, "join-now");
});

test("pages: a period older than the detailed events says so", async () => {
  const r = await reports.pagesReport(db, cfg({ eventRetentionDays: 7 }), range, {}, NOW);
  assert.equal(r.eventsPartial, true);
  assert.ok(r.notes.some((x) => x.includes("kept for 7 days")));
});

test("audience: small places fold into Other, states carry affiliate counts and the coverage gap", async () => {
  const r = await reports.audienceReport(db, cfg({ minCellSize: 2 }), range, null, {}, NOW, { NY: 3, TX: 0 });
  const st = Object.fromEntries(r.states.map((s) => [s.region, s]));
  assert.ok(st.NY); assert.ok(st.CA);
  assert.equal(st.VT, undefined, "one visit in Vermont is under the minimum and is never shown alone");
  assert.equal(st.NY.activeAffiliates, 3);
  assert.deepEqual(r.uncovered.map((s) => s.region).includes("NY"), false);
  assert.ok(r.uncovered.every((s) => s.activeAffiliates === 0 && s.sessions >= 2));
  assert.ok(r.notes.some((x) => x.includes("fewer than 2")));
  assert.ok(r.devices.find((d) => d.key === "mobile"));
  assert.deepEqual(r.visitorTypes.map((v) => v.key).sort(), ["new", "returning"]);
});

test("foldSmall never hides unknown places inside Other", () => {
  const rows = [
    { key: "US", sessions: 9, visitors: 5, newVisitors: 5, pageViews: 1, engagedSessions: 1, engagedMs: 1 },
    { key: "CA", sessions: 1, visitors: 1, newVisitors: 1, pageViews: 1, engagedSessions: 0, engagedMs: 0 },
    { key: null, sessions: 1, visitors: 1, newVisitors: 1, pageViews: 0, engagedSessions: 0, engagedMs: 0 },
  ];
  const f = reports.foldSmall(rows, 3);
  assert.deepEqual(f.rows.map((r) => r.key), ["US", "Other", null]);
  assert.equal(f.folded, 1);
});
