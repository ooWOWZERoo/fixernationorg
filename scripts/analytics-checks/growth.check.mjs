// Real-SQL check of Growth Insights (rules over the real reports) and the weekly
// summary run. See README.md. Runs only against a throwaway local Postgres,
// because it drops the public schema first.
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
const growth = await import(WT + "/src/lib/analytics/growth-report.ts");
const weekly = await import(WT + "/src/lib/analytics/weekly-summary.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");

const url = process.env.ANALYTICS_SCRATCH_DB_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  throw new Error("Set ANALYTICS_SCRATCH_DB_URL to a throwaway local Postgres (127.0.0.1 or localhost). Refusing to run.");
}
const pool = new Pool({ connectionString: url });
const db = new PrismaClient({ adapter: new PrismaPg(pool), log: ["error"] });
const q = (s) => db.$executeRawUnsafe(s);
const NOW = new Date("2027-03-22T12:00:00Z"); // a Monday, 08:00 in New York
const cfg = (o = {}) => parseConfig({ enabled: true, weeklySummaryRecipients: "a@example.com,b@example.com", ...o });
const campaign = { source: null, medium: null, campaign: null, content: null, term: null, refCode: null, promoCode: null };
let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
async function visit(at, who, pages = ["/"]) {
  return store.ingest(db, cfg(), {
    ctx: { now: new Date(at), visitorCookie: who, sessionCookie: null, userId: null, authState: "guest", deviceCategory: "desktop", browser: "Chrome", os: "macOS", language: "en", screenSize: "large", country: "US", region: "NY", referrerHost: null, campaign, channel: "direct" },
    path: pages[0], heartbeat: false, events: pages.map((p) => ({ id: uuid(), name: "page_view", path: p, props: {} })),
  });
}

before(async () => {
  await q(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await q(`CREATE TYPE "AdminRole" AS ENUM ('NONE','ADMIN','SUPER_ADMIN')`);
  await q(`CREATE TYPE "MembershipSource" AS ENUM ('STRIPE','GIFT_CODE','MANUAL_GRANT')`);
  await q(`CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING','ACTIVE','PAST_DUE','CANCELED','INCOMPLETE')`);
  await q(`CREATE TYPE "ContactConsentTopic" AS ENUM ('NEWSLETTERS','CAMPAIGNS')`);
  await q(`CREATE TYPE "ApplicationType" AS ENUM ('PROVIDER','AMBASSADOR','AFFILIATE')`);
  await q(`CREATE TYPE "RsvpStatus" AS ENUM ('REGISTERED','CANCELLED','WAITLISTED')`);
  await q(`CREATE TYPE "CampaignChannelType" AS ENUM ('EMAIL','PUSH')`);
  await q(`CREATE TYPE "CommissionLedgerStatus" AS ENUM ('PENDING','APPROVED','PAID','REVERSED','ON_HOLD','CANCELLED')`);
  await q(`CREATE TYPE "ActionStatus" AS ENUM ('PENDING','COMPLETED','SKIPPED')`);
  await q(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "name" TEXT, "adminRole" "AdminRole" NOT NULL DEFAULT 'NONE', "emailVerified" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "UserMembership" ("id" TEXT PRIMARY KEY, "userId" TEXT UNIQUE NOT NULL, "source" "MembershipSource" NOT NULL, "status" "SubscriptionStatus" NOT NULL, "currentPeriodEnd" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "Contact" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL)`);
  await q(`CREATE TABLE "ContactConsent" ("id" TEXT PRIMARY KEY, "contactId" TEXT NOT NULL, "topic" "ContactConsentTopic" NOT NULL, "optedIn" BOOLEAN NOT NULL, "optedInAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "UserApplication" ("id" TEXT PRIMARY KEY, "type" "ApplicationType" NOT NULL, "email" TEXT NOT NULL, "submittedAt" TIMESTAMP(3), "markedSpam" BOOLEAN NOT NULL DEFAULT false)`);
  await q(`CREATE TABLE "EventRsvp" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "status" "RsvpStatus" NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "Campaign" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "channelType" "CampaignChannelType" NOT NULL, "sentAt" TIMESTAMP(3))`);
  await q(`CREATE TABLE "CampaignMetric" ("id" TEXT PRIMARY KEY, "campaignId" TEXT NOT NULL, "totalSent" INT NOT NULL, "totalDelivered" INT NOT NULL, "totalOpened" INT NOT NULL, "totalClicked" INT NOT NULL, "totalUnsubscribed" INT NOT NULL)`);
  await q(`CREATE TABLE "AmbassadorProfile" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "referralCode" TEXT NOT NULL)`);
  await q(`CREATE TABLE "Referral" ("id" TEXT PRIMARY KEY, "ambassadorId" TEXT NOT NULL, "referralCode" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "AffiliateAssignment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await q(`CREATE TABLE "CommissionLedger" ("id" TEXT PRIMARY KEY, "affiliateId" TEXT NOT NULL, "status" "CommissionLedgerStatus" NOT NULL, "commissionAmount" NUMERIC(10,2) NOT NULL, "currency" TEXT NOT NULL DEFAULT 'usd', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "CronJob" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "status" TEXT, "lastRunAt" TIMESTAMP(3), "errorMessage" TEXT)`);
  await q(`CREATE TABLE "DailyCheckIn" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "date" DATE NOT NULL, "mood" INT NOT NULL, "energy" INT NOT NULL, "note" TEXT, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "ChallengeEnrollment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await q(`CREATE TABLE "ChallengeCompletion" ("id" TEXT PRIMARY KEY, "enrollmentId" TEXT NOT NULL, "reflection" TEXT, "completedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "PathwayEnrollment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await q(`CREATE TABLE "PathwayProgress" ("id" TEXT PRIMARY KEY, "enrollmentId" TEXT NOT NULL, "completedAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "MemberAction" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "title" TEXT NOT NULL, "status" "ActionStatus" NOT NULL, "completedAt" TIMESTAMP(3))`);
  await q(`CREATE TABLE "Post" ("id" TEXT PRIMARY KEY, "authorId" TEXT NOT NULL, "body" TEXT NOT NULL, "deletedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "Comment" ("id" TEXT PRIMARY KEY, "authorId" TEXT NOT NULL, "body" TEXT NOT NULL, "deletedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "MorningBoostFavorite" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)`);
  await q(`CREATE TABLE "BlogFavorite" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL)`);
  const dirs = fs.readdirSync(WT + "/prisma/migrations").filter((d) => /^\d+_analytics_/.test(d)).sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(WT + "/prisma/migrations/" + dir + "/migration.sql", "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await q(stmt);
  }
  await q(`INSERT INTO "Setting" VALUES ('analytics.enabled','true', now())`);
  store.clearConfigCache();
  await q(`INSERT INTO "User" ("id","email","name","createdAt") VALUES ('u1','u1@example.com','One','2027-01-10T15:00:00Z')`);
  await q(`INSERT INTO "UserMembership" ("id","userId","source","status","createdAt") VALUES ('m1','u1','STRIPE','ACTIVE','2027-01-10T15:00:00Z')`);
  await q(`INSERT INTO "DailyCheckIn" VALUES ('c1','u1','2027-03-16',3,3,'private',  '2027-03-16T15:00:00Z')`);
  await visit("2027-03-16T15:00:00Z", null, ["/", "/register"]);
});
after(async () => { await db.$disconnect(); await pool.end(); });

test("the growth report runs every underlying report together without error", async () => {
  const { range, compareRange } = weekly.summaryRanges(NOW, "America/New_York");
  const r = await growth.growthReport(db, cfg(), range, compareRange, NOW);
  assert.equal(r.noData, false);
  assert.equal(r.headline.length, 4);
  assert.equal(r.headline[0].label, "Visitors");
  assert.equal(r.headline[0].value, "1");
  assert.equal(r.headline[3].value, "100%", "the one eligible member checked in");
  assert.ok(Array.isArray(r.findings));
  assert.ok(r.notes.some((x) => /No AI model/.test(x)));
});

test("a period with no visits says so and runs no other rule", async () => {
  const r = await growth.growthReport(db, cfg(), { from: "2027-03-01", to: "2027-03-07" }, null, NOW);
  assert.equal(r.noData, true);
  assert.deepEqual(r.findings.map((f) => f.id), ["no-visits"]);
});

test("the weekly summary sends once per week and remembers it", async () => {
  const sent = [];
  const send = async (to, mail) => { sent.push([to, mail.subject]); };
  const first = await weekly.runWeeklySummary(db, cfg(), NOW, send, "https://example.org");
  assert.deepEqual([first.sent, first.failed, first.skipped], [2, 0, null]);
  assert.deepEqual(sent.map((s) => s[0]), ["a@example.com", "b@example.com"]);
  assert.match(sent[0][1], /Mar 15, 2027 to Mar 21, 2027/);
  const again = await weekly.runWeeklySummary(db, cfg(), NOW, send, "https://example.org");
  assert.equal(again.skipped, "already_sent");
  assert.equal(sent.length, 2, "a retried cron run sends nothing more");
  const stored = await db.$queryRaw`SELECT "value" FROM "Setting" WHERE "key" = 'analytics.weeklySummaryLastSent'`;
  assert.equal(stored[0].value, "2027-03-21");
});

test("it is off with no recipients or with collection off, and sends nothing for a week before collection began", async () => {
  const send = async () => { throw new Error("must not send"); };
  assert.equal((await weekly.runWeeklySummary(db, cfg({ weeklySummaryRecipients: "" }), NOW, send, "x")).skipped, "no_recipients");
  assert.equal((await weekly.runWeeklySummary(db, cfg({ enabled: false }), NOW, send, "x")).skipped, "disabled");
  await q(`DELETE FROM "Setting" WHERE "key" = 'analytics.weeklySummaryLastSent'`);
  // The week before collection began has no data at all, so nothing is sent.
  const before = new Date("2027-03-08T12:00:00Z");
  assert.equal((await weekly.runWeeklySummary(db, cfg(), before, send, "x")).skipped, "no_data");
});

test("a quiet week after collection began is still sent, because zero visits is worth knowing", async () => {
  await q(`DELETE FROM "Setting" WHERE "key" = 'analytics.weeklySummaryLastSent'`);
  const mails = [];
  const r = await weekly.runWeeklySummary(db, cfg({ weeklySummaryRecipients: "a@example.com" }), new Date("2027-04-12T12:00:00Z"), async (to, m) => { mails.push(m); }, "https://example.org");
  assert.equal(r.sent, 1);
  assert.match(mails[0].text, /Visitors: 0/);
});

test("one failing recipient does not stop the others, and the week is still remembered", async () => {
  await q(`DELETE FROM "Setting" WHERE "key" = 'analytics.weeklySummaryLastSent'`);
  const got = [];
  const send = async (to) => { if (to === "a@example.com") throw new Error("mailbox full"); got.push(to); };
  const r = await weekly.runWeeklySummary(db, cfg(), NOW, send, "https://example.org");
  assert.deepEqual([r.sent, r.failed], [1, 1]);
  assert.deepEqual(got, ["b@example.com"]);
  assert.match(r.message, /1 failed/);
  assert.equal((await weekly.runWeeklySummary(db, cfg(), NOW, send, "x")).skipped, "already_sent");
});
