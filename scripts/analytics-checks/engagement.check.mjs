// Real-SQL check of src/lib/analytics/engagement.ts. See README.md. Runs only
// against a throwaway local Postgres, because it drops the public schema first.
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
const eng = await import(WT + "/src/lib/analytics/engagement.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");

const url = process.env.ANALYTICS_SCRATCH_DB_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  throw new Error("Set ANALYTICS_SCRATCH_DB_URL to a throwaway local Postgres (127.0.0.1 or localhost). Refusing to run.");
}
const pool = new Pool({ connectionString: url });
const db = new PrismaClient({ adapter: new PrismaPg(pool), log: ["error"] });
const cfg = (o = {}) => parseConfig({ enabled: true, ...o });
const NOW = new Date("2027-03-20T16:00:00Z");
const range = { from: "2027-03-01", to: "2027-03-20" };
const q = (s) => db.$executeRawUnsafe(s);

before(async () => {
  await q(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await q(`CREATE TYPE "AdminRole" AS ENUM ('NONE','ADMIN','SUPER_ADMIN')`);
  await q(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "adminRole" "AdminRole" NOT NULL DEFAULT 'NONE', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TYPE "MembershipSource" AS ENUM ('STRIPE','GIFT_CODE','MANUAL_GRANT')`);
  await q(`CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING','ACTIVE','PAST_DUE','CANCELED','INCOMPLETE')`);
  await q(`CREATE TABLE "UserMembership" ("id" TEXT PRIMARY KEY, "userId" TEXT UNIQUE NOT NULL, "source" "MembershipSource" NOT NULL, "status" "SubscriptionStatus" NOT NULL, "currentPeriodEnd" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL)`);
  // The tables hold the private columns too, to make sure the report never needs them.
  await q(`CREATE TABLE "DailyCheckIn" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "date" DATE NOT NULL, "mood" INT NOT NULL, "energy" INT NOT NULL, "note" TEXT, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "ChallengeEnrollment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await q(`CREATE TABLE "ChallengeCompletion" ("id" TEXT PRIMARY KEY, "enrollmentId" TEXT NOT NULL, "reflection" TEXT, "completedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "PathwayEnrollment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await q(`CREATE TABLE "PathwayProgress" ("id" TEXT PRIMARY KEY, "enrollmentId" TEXT NOT NULL, "completedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TYPE "ActionStatus" AS ENUM ('PENDING','COMPLETED','SKIPPED')`);
  await q(`CREATE TABLE "MemberAction" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "title" TEXT NOT NULL, "status" "ActionStatus" NOT NULL, "completedAt" TIMESTAMP(3))`);
  await q(`CREATE TABLE "Post" ("id" TEXT PRIMARY KEY, "authorId" TEXT NOT NULL, "body" TEXT NOT NULL, "deletedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "Comment" ("id" TEXT PRIMARY KEY, "authorId" TEXT NOT NULL, "body" TEXT NOT NULL, "deletedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TYPE "RsvpStatus" AS ENUM ('REGISTERED','CANCELLED','WAITLISTED')`);
  await q(`CREATE TABLE "EventRsvp" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "status" "RsvpStatus" NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "MorningBoostFavorite" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "BlogFavorite" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "CronJob" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "status" TEXT, "lastRunAt" TIMESTAMP(3), "errorMessage" TEXT)`);
  const dirs = fs.readdirSync(WT + "/prisma/migrations").filter((d) => /^\d+_analytics_/.test(d)).sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(WT + "/prisma/migrations/" + dir + "/migration.sql", "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await q(stmt);
  }

  const T = (s) => `'${s}T15:00:00Z'`;
  await q(`INSERT INTO "User" ("id","email","adminRole") VALUES
    ('u1','u1@example.com','NONE'),('u2','u2@example.com','NONE'),('u3','u3@example.com','NONE'),('u4','u4@example.com','NONE'),
    ('u5','u5@example.com','NONE'),('u6','u6@example.com','NONE'),('u7','u7@example.com','NONE'),('u8','qa-member@fixernation.org','NONE'),
    ('u9','staff@example.com','ADMIN'),('u10','u10@example.com','NONE'),('u11','u11@example.com','NONE')`);
  await q(`INSERT INTO "UserMembership" VALUES
    ('m1','u1','STRIPE','ACTIVE',null,${T("2027-01-15")}),
    ('m2','u2','STRIPE','TRIALING',null,${T("2027-03-02")}),
    ('m3','u3','GIFT_CODE','ACTIVE',null,${T("2027-02-01")}),
    ('m4','u4','STRIPE','CANCELED',${T("2027-03-10")},${T("2027-02-10")}),
    ('m5','u5','STRIPE','CANCELED',${T("2027-04-05")},${T("2027-02-20")}),
    ('m6','u6','STRIPE','INCOMPLETE',null,${T("2027-02-12")}),
    ('m7','u7','STRIPE','ACTIVE',null,${T("2027-03-25")}),
    ('m8','u8','STRIPE','ACTIVE',null,${T("2027-01-20")}),
    ('m9','u9','MANUAL_GRANT','ACTIVE',null,${T("2027-01-20")}),
    ('m10','u10','STRIPE','ACTIVE',null,${T("2027-01-22")}),
    ('m11','u11','STRIPE','ACTIVE',null,${T("2027-01-25")})`);
  // u1: check-ins in Feb and Mar (the note and mood are private and must not matter)
  await q(`INSERT INTO "DailyCheckIn" VALUES ('c1','u1','2027-03-05',2,3,'private note',${T("2027-03-05")}),('c2','u1','2027-02-10',4,4,'private',${T("2027-02-10")})`);
  await q(`INSERT INTO "Post" VALUES ('p1','u2','a post',null,${T("2027-03-10")}),('p2','u10','removed',${T("2027-03-11")},${T("2027-03-11")})`);
  await q(`INSERT INTO "Comment" VALUES ('k1','u8','test account comment',null,${T("2027-03-10")})`);
  await q(`INSERT INTO "EventRsvp" VALUES ('r1','u5','REGISTERED',${T("2027-03-06")}),('r2','u10','CANCELLED',${T("2027-03-06")}),('r3','u4','REGISTERED',${T("2027-03-05")})`);
  await q(`INSERT INTO "MemberAction" VALUES ('a1','u10','x','PENDING',null),('a2','u9','staff plan','COMPLETED',${T("2027-03-05")})`);
  await q(`INSERT INTO "ChallengeEnrollment" VALUES ('ce1','u11')`);
  await q(`INSERT INTO "ChallengeCompletion" VALUES ('cc1','ce1','my reflection',${T("2027-03-12")})`);
  await q(`INSERT INTO "PathwayEnrollment" VALUES ('pe1','u11')`);
  await q(`INSERT INTO "PathwayProgress" VALUES ('pp1','pe1',${T("2027-03-13")})`);
  await q(`INSERT INTO "MorningBoostFavorite" VALUES ('f1','u11',${T("2027-03-14")}),('f2','u8',${T("2027-03-14")})`);
  await q(`INSERT INTO "BlogFavorite" VALUES ('f3','u2',${T("2027-03-15")})`);
  await q(`INSERT INTO "Setting" VALUES ('analytics.enabled','true', now())`);
  store.clearConfigCache();
});
after(async () => { await db.$disconnect(); await pool.end(); });

test("the rate counts eligible members at the end of the period who did something inside it", async () => {
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  // Eligible at Mar 21 00:00 local: u1 u2 u3 u5 (cancelled, paid to Apr 5) u10 u11. Not: u4 (ended Mar 10), u6 incomplete, u7 starts later, u8 test, u9 staff.
  assert.equal(r.current.eligible.value, 6);
  // Engaged: u1 check-in, u2 post, u5 registration, u11 challenge step. Not: u3 nothing, u10 only a removed post, a cancelled RSVP and a pending action.
  assert.equal(r.current.engaged.value, 4);
  assert.equal(r.current.rate.value, 4 / 6);
  assert.equal(r.current.notEngaged.value, 2);
  assert.equal(r.empty, false);
});

test("each counted action is attributed to who did it, and only eligible members count", async () => {
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  const g = Object.fromEntries(r.groups.map((x) => [x.group, x]));
  assert.deepEqual([g.checkin.members, g.checkin.actions], [1, 1], "the February check-in is outside the period");
  assert.deepEqual([g.progress.members, g.progress.actions], [1, 2], "one challenge step and one pathway stage");
  assert.deepEqual([g.plan.members, g.plan.actions], [0, 0], "pending and staff actions are not counted");
  assert.deepEqual([g.community.members, g.community.actions], [1, 1], "the removed post and the test account's comment are not counted");
  assert.deepEqual([g.event.members, g.event.actions], [1, 1], "a cancelled registration and an ineligible member are not counted");
  assert.deepEqual([g.favorite.members, g.favorite.actions], [2, 2], "u11 saved a Morning Boost, u2 a blog, the test account's is left out");
});

test("weekly rate uses who was eligible at the end of each week", async () => {
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  assert.deepEqual(r.weekly.map((w) => w.from), ["2027-03-01", "2027-03-08", "2027-03-15"]);
  // Week 1 ends Mar 8: eligible u1 u2 u3 u4 (still paid to Mar 10) u5 u10 u11 = 7. Engaged: u1 u4 (Mar 5) u5 (Mar 6) = 3.
  assert.deepEqual([r.weekly[0].eligible, r.weekly[0].engaged], [7, 3]);
  // Week 2 ends Mar 15: u4 has gone. Eligible 6. Engaged: u2 (Mar 10), u11 (Mar 12 to 15) = 2.
  assert.deepEqual([r.weekly[1].eligible, r.weekly[1].engaged], [6, 2]);
  assert.deepEqual([r.weekly[2].eligible, r.weekly[2].engaged], [6, 1], "u2's blog favorite on Mar 15 falls in week 3; u11's actions were earlier");
});

test("comparison period is counted on its own", async () => {
  const r = await eng.engagementReport(db, cfg(), { from: "2027-03-08", to: "2027-03-20" }, { from: "2027-02-01", to: "2027-02-14" }, NOW);
  // Feb 1 to 14 ends Feb 15 local: u1 (Jan 15), u3, u8/u9 excluded, u10, u11, u4 (Feb 10, paid to Mar 10) eligible = u1 u3 u4 u10 u11 = 5. u2 and u5 had not started. Engaged: u1 (Feb 10 check-in).
  assert.deepEqual([r.previous.eligible.value, r.previous.engaged.value], [5, 1]);
});

test("a period before any membership has nobody eligible, so the rate is not available", async () => {
  const r = await eng.engagementReport(db, cfg(), { from: "2026-06-01", to: "2026-06-30" }, null, NOW);
  assert.equal(r.empty, true);
  assert.equal(r.current.rate.state, "unavailable");
  assert.equal(r.current.eligible.state, "zero");
  assert.ok(r.weekly.every((w) => w.rate === null));
});

test("cohorts group memberships by start month and show the share active in each month since", async () => {
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  assert.deepEqual(r.cohortMonths, ["2026-10-01", "2026-11-01", "2026-12-01", "2027-01-01", "2027-02-01", "2027-03-01"]);
  const jan = r.cohorts.find((c) => c.month === "2027-01-01");
  assert.equal(jan.size, 3, "u1 u10 u11 started in January; test and staff accounts are left out");
  assert.equal(jan.cells.length, 3);
  assert.equal(jan.cells[0].engaged, 0, "nobody in the January cohort did anything in January");
  assert.equal(jan.cells[1].engaged, 1, "u1's February check-in");
  assert.equal(jan.cells[2].engaged, 2, "u1 in March and u11 in March");
  assert.equal(jan.cells[2].partial, true);
  assert.equal(jan.cells[1].partial, false);
  assert.equal(jan.lowSample, true);
  const feb = r.cohorts.find((c) => c.month === "2027-02-01");
  assert.equal(feb.size, 3, "u3, u4, u5 (u6 never completed checkout)");
  const oct = r.cohorts.find((c) => c.month === "2026-10-01");
  assert.equal(oct.size, 0);
  assert.ok(oct.cells.every((c) => c === null), "an empty cohort is not available, not 0%");
});

test("content views come from page detail, and favorites from the records", async () => {
  const campaign = { source: null, medium: null, campaign: null, content: null, term: null, refCode: null, promoCode: null };
  let n = 0;
  const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
  const go = async (cookie, at, slug) => store.ingest(db, cfg(), {
    ctx: { now: new Date(at), visitorCookie: cookie, sessionCookie: null, userId: null, authState: "guest", deviceCategory: "desktop", browser: "Chrome", os: "macOS", language: "en", screenSize: "large", country: "US", region: "NY", referrerHost: null, campaign, channel: "direct" },
    path: "/blog/[slug]", heartbeat: false, events: [{ id: uuid(), name: "page_view", path: "/blog/[slug]", props: { content: slug } }, { id: uuid(), name: "page_view", path: "/about", props: {} }],
  });
  const a = await go(null, "2027-03-10T15:00:00Z", "five-habits");
  await go(null, "2027-03-11T15:00:00Z", "five-habits");
  await go(a.visitorId, "2027-03-12T15:00:00Z", "five-habits");
  await go(null, "2027-03-12T16:00:00Z", "calm-mornings");
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  assert.deepEqual(r.content.map((c) => [c.slug, c.views, c.visitors]), [["five-habits", 3, 2], ["calm-mornings", 1, 1]]);
  assert.deepEqual(r.favorites, { morningBoost: 1, blog: 1 });
});

test("content is not available for dates older than the page detail", async () => {
  const r = await eng.engagementReport(db, cfg({ eventRetentionDays: 7 }), range, null, NOW);
  assert.equal(r.content, null);
  assert.match(r.contentNote, /limited time/);
});

test("turning off the staff and test-account exclusions brings them back", async () => {
  const r = await eng.engagementReport(db, cfg({ excludeStaff: false, excludeTestAccounts: false }), range, null, NOW);
  assert.equal(r.current.eligible.value, 8, "u8 and u9 are now eligible");
  assert.equal(r.current.engaged.value, 6, "u8's comment and u9's completed action now count");
});

test("export tables match the report", async () => {
  const { engagementTable } = await import(WT + "/src/lib/analytics/exports.ts");
  const r = await eng.engagementReport(db, cfg(), range, null, NOW);
  assert.equal(engagementTable("summary", r).rows[2].current, 66.7);
  assert.equal(engagementTable("weekly", r).rows.length, 3);
  assert.equal(engagementTable("groups", r).rows.length, 6);
  const coh = engagementTable("cohorts", r);
  assert.equal(coh.rows.length, 6);
  assert.equal(coh.columns.length, 8);
  assert.equal(engagementTable("content", r).rows.length, 2);
  assert.equal(engagementTable("nope", r), null);
});
