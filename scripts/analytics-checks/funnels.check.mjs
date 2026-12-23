// Real-SQL check of the Phase 3 code: outcomes.ts, funnel-queries.ts and
// campaign-reports.ts. See README.md. Runs only against a throwaway local
// Postgres, because it drops the public schema first.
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
const outcomes = await import(WT + "/src/lib/analytics/outcomes.ts");
const funnels = await import(WT + "/src/lib/analytics/funnel-queries.ts");
const camp = await import(WT + "/src/lib/analytics/campaign-reports.ts");
const { parseConfig } = await import(WT + "/src/lib/analytics/config.ts");

const url = process.env.ANALYTICS_SCRATCH_DB_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  throw new Error("Set ANALYTICS_SCRATCH_DB_URL to a throwaway local Postgres (127.0.0.1 or localhost). Refusing to run.");
}
const pool = new Pool({ connectionString: url });
const db = new PrismaClient({ adapter: new PrismaPg(pool), log: ["error"] });

const cfg = (o = {}) => parseConfig({ enabled: true, ...o });
const NOW = new Date("2027-03-20T16:00:00Z");
const campaign = (o = {}) => ({ source: null, medium: null, campaign: null, content: null, term: null, refCode: null, promoCode: null, ...o });
let n = 0;
const uuid = () => "00000000-0000-4000-8000-" + String(++n).padStart(12, "0");
const vis = {};
const ses = {};

async function visit({ at, who, channel = "direct", pages = ["/"], camp: c = {}, userId = null }) {
  const events = pages.map((p) => ({ id: uuid(), name: "page_view", path: p, props: {} }));
  const r = await store.ingest(db, cfg(), {
    ctx: {
      now: new Date(at), visitorCookie: vis[who] ?? null, sessionCookie: null, userId, authState: userId ? "signed_in" : "guest",
      deviceCategory: "desktop", browser: "Chrome", os: "macOS", language: "en", screenSize: "large", country: "US", region: "NY",
      referrerHost: null, campaign: campaign(c), channel,
    },
    path: pages[0], heartbeat: false, events,
  });
  vis[who] = r.visitorId; ses[who] = r.sessionId;
  return r;
}

/** The headers a browser that allowed analytics would send. */
const cookies = (who, extra = "") => ({ headers: { cookie: `fn_consent=a1; fn_vid=${vis[who]}; fn_sid=${ses[who]}${extra}` } });
const emit = (name, key, o = {}) => outcomes.recordOutcome(db, { name, sourceKey: key, now: new Date(o.at), ...o });

before(async () => {
  await db.$executeRawUnsafe(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await db.$executeRawUnsafe(`CREATE TYPE "AdminRole" AS ENUM ('NONE','ADMIN','SUPER_ADMIN')`);
  await db.$executeRawUnsafe(`CREATE TABLE "User" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "name" TEXT, "adminRole" "AdminRole" NOT NULL DEFAULT 'NONE', "emailVerified" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TYPE "MembershipSource" AS ENUM ('STRIPE','GIFT_CODE','MANUAL_GRANT')`);
  await db.$executeRawUnsafe(`CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING','ACTIVE','PAST_DUE','CANCELED','INCOMPLETE')`);
  await db.$executeRawUnsafe(`CREATE TABLE "UserMembership" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "source" "MembershipSource" NOT NULL, "status" "SubscriptionStatus" NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TABLE "Contact" ("id" TEXT PRIMARY KEY, "email" TEXT NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TYPE "ContactConsentTopic" AS ENUM ('NEWSLETTERS','CAMPAIGNS')`);
  await db.$executeRawUnsafe(`CREATE TABLE "ContactConsent" ("id" TEXT PRIMARY KEY, "contactId" TEXT NOT NULL, "topic" "ContactConsentTopic" NOT NULL, "optedIn" BOOLEAN NOT NULL, "optedInAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TYPE "ApplicationType" AS ENUM ('PROVIDER','AMBASSADOR','AFFILIATE')`);
  await db.$executeRawUnsafe(`CREATE TABLE "UserApplication" ("id" TEXT PRIMARY KEY, "type" "ApplicationType" NOT NULL, "email" TEXT NOT NULL, "submittedAt" TIMESTAMP(3), "markedSpam" BOOLEAN NOT NULL DEFAULT false)`);
  await db.$executeRawUnsafe(`CREATE TYPE "RsvpStatus" AS ENUM ('REGISTERED','CANCELLED','WAITLISTED')`);
  await db.$executeRawUnsafe(`CREATE TABLE "EventRsvp" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "status" "RsvpStatus" NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TYPE "CampaignChannelType" AS ENUM ('EMAIL','PUSH')`);
  await db.$executeRawUnsafe(`CREATE TABLE "Campaign" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "channelType" "CampaignChannelType" NOT NULL, "sentAt" TIMESTAMP(3))`);
  await db.$executeRawUnsafe(`CREATE TABLE "CampaignMetric" ("id" TEXT PRIMARY KEY, "campaignId" TEXT NOT NULL, "totalSent" INT NOT NULL, "totalDelivered" INT NOT NULL, "totalOpened" INT NOT NULL, "totalClicked" INT NOT NULL, "totalUnsubscribed" INT NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE "AmbassadorProfile" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "referralCode" TEXT NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE "Referral" ("id" TEXT PRIMARY KEY, "ambassadorId" TEXT NOT NULL, "referralCode" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TABLE "AffiliateAssignment" ("id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TYPE "CommissionLedgerStatus" AS ENUM ('PENDING','APPROVED','PAID','REVERSED','ON_HOLD','CANCELLED')`);
  await db.$executeRawUnsafe(`CREATE TABLE "CommissionLedger" ("id" TEXT PRIMARY KEY, "affiliateId" TEXT NOT NULL, "status" "CommissionLedgerStatus" NOT NULL, "commissionAmount" NUMERIC(10,2) NOT NULL, "currency" TEXT NOT NULL DEFAULT 'usd', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT now())`);
  await db.$executeRawUnsafe(`CREATE TABLE "Setting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL)`);
  await db.$executeRawUnsafe(`CREATE TABLE "CronJob" ("id" TEXT PRIMARY KEY, "key" TEXT UNIQUE NOT NULL, "status" TEXT, "lastRunAt" TIMESTAMP(3), "errorMessage" TEXT)`);
  const dirs = fs.readdirSync(WT + "/prisma/migrations").filter((d) => /^\d+_analytics_/.test(d)).sort();
  for (const dir of dirs) {
    const sql = fs.readFileSync(WT + "/prisma/migrations/" + dir + "/migration.sql", "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await db.$executeRawUnsafe(stmt);
  }
  // Collection on, everything else at its default.
  await db.$executeRawUnsafe(`INSERT INTO "Setting" VALUES ('analytics.enabled','true', now())`);
  store.clearConfigCache();

  const D = (d, t = "15:00:00") => `${d}T${t}Z`;
  await db.$executeRawUnsafe(`INSERT INTO "User" ("id","email","name","adminRole","createdAt") VALUES
    ('ua','a@example.com','Ann','NONE','${D("2027-03-12")}'), ('ub','b@example.com','Bo','NONE','${D("2027-03-12")}'),
    ('uc','c@example.com','Cy','NONE','${D("2027-03-13")}'), ('uf','f@example.com','Fay','NONE','${D("2027-03-13")}'),
    ('uq','qa-member@fixernation.org','QA','NONE','${D("2027-03-13")}'), ('us','staff@example.com','Staff','ADMIN','${D("2027-03-13")}'),
    ('ux','x@example.com','Ex','NONE','${D("2027-03-13")}')`);

  // A: sign-up page -> account -> verified email
  await visit({ at: D("2027-03-12", "14:00:00"), who: "a", channel: "organic_search", pages: ["/", "/register"] });
  // B: membership page -> checkout -> membership -> payment
  await visit({ at: D("2027-03-12", "15:00:00"), who: "b", channel: "email", pages: ["/join"], camp: { source: "newsletter", medium: "email", campaign: "spring-sale" } });
  // C: arrives with a referral code, opens the sign-up page, registers
  await visit({ at: D("2027-03-13", "14:00:00"), who: "c", channel: "affiliate", pages: ["/register"], camp: { refCode: "AB12CD" } });
  // D: only visits
  await visit({ at: D("2027-03-13", "15:00:00"), who: "d", channel: "direct", pages: ["/"] });
  // E: provider page, applies
  await visit({ at: D("2027-03-13", "16:00:00"), who: "e", channel: "direct", pages: ["/become-a-provider"] });
  // F: never opened the sign-up page in this funnel, but an account was created from their browser
  await visit({ at: D("2027-03-13", "17:00:00"), who: "f", channel: "direct", pages: ["/about"] });
  // Outcome-tracking starts here (2027-03-12). Earlier days have nothing.
});
after(async () => { await db.$disconnect(); await pool.end(); });

const range = { from: "2027-03-10", to: "2027-03-20" };
const find = (r, key) => r.funnels.find((f) => f.key === key);
const counts = (f) => f.steps.map((s) => s.count.value);

test("outcome ids are stable, so a retry cannot store a second one", async () => {
  assert.equal(outcomes.outcomeEventId("registration_completed", "ua"), "srv:registration_completed:ua");
  const first = await emit("registration_completed", "ua", { at: "2027-03-12T14:05:00Z", req: cookies("a"), userId: "ua", email: "a@example.com" });
  assert.deepEqual([first.stored, first.skipped], [true, null]);
  const again = await emit("registration_completed", "ua", { at: "2027-03-12T14:06:00Z", req: cookies("a"), userId: "ua", email: "a@example.com" });
  assert.equal(again.stored, false, "same record, same event id, stored once");
});

test("outcomes link to the visit through the cookies, then through the account", async () => {
  // The visitor was linked to the account at registration, so a webhook (no browser) finds them.
  const link = await db.$queryRaw`SELECT "userId" FROM "AnalyticsVisitor" WHERE "id" = ${vis.a}`;
  assert.equal(link[0].userId, "ua");
  const hook = await emit("email_verified", "ua", { at: "2027-03-12T14:30:00Z", userId: "ua" });
  assert.equal(hook.stored, true, "no cookies, found through the account link");

  // B: the checkout is opened in the browser, the rest arrive from Stripe with no browser.
  assert.equal((await emit("registration_completed", "ub", { at: "2027-03-12T15:02:00Z", req: cookies("b"), userId: "ub", email: "b@example.com" })).stored, true);
  assert.equal((await emit("checkout_started", "cs_1", { at: "2027-03-12T15:05:00Z", req: cookies("b"), userId: "ub" })).stored, true);
  assert.equal((await emit("membership_activated", "ub", { at: "2027-03-12T15:10:00Z", userId: "ub" })).stored, true);
  assert.equal((await emit("purchase_completed", "sub_1", { at: "2027-03-12T15:11:00Z", userId: "ub", props: { amountCents: 4900, currency: "usd" } })).stored, true);

  // C
  assert.equal((await emit("registration_completed", "uc", { at: "2027-03-13T14:05:00Z", req: cookies("c"), userId: "uc", email: "c@example.com" })).stored, true);
  // E (a guest applicant, no account)
  assert.equal((await emit("provider_application_submitted", "app_1", { at: "2027-03-13T16:10:00Z", req: cookies("e"), email: "e@example.com" })).stored, true);
  // F: an account without ever opening /register (reached by another route)
  assert.equal((await emit("registration_completed", "uf", { at: "2027-03-13T17:05:00Z", req: cookies("f"), userId: "uf", email: "f@example.com" })).stored, true);
});

test("who is never recorded: test accounts, staff, declined consent, GPC, unknown visitors, bad input", async () => {
  const skip = async (o) => (await emit("registration_completed", "k" + ++n, { at: "2027-03-14T10:00:00Z", ...o })).skipped;
  assert.equal(await skip({ req: cookies("d"), userId: "uq", email: "qa-member@fixernation.org" }), "test_account");
  assert.equal(await skip({ req: cookies("d"), userId: "us" }), "staff");
  assert.equal(await skip({ req: { headers: { cookie: `fn_vid=${vis.d}; fn_sid=${ses.d}` } }, userId: "ux" }), "consent", "cookies but no consent cookie");
  assert.equal(await skip({ req: { headers: { ...cookies("d").headers, "sec-gpc": "1" } }, userId: "ux" }), "gpc");
  assert.equal(await skip({ userId: "ux" }), "no_visit", "no browser and no linked visitor");
  assert.equal((await outcomes.recordOutcome(db, { name: "page_view", sourceKey: "x" })).skipped, "invalid", "browser events cannot be written as outcomes");
  assert.equal((await outcomes.recordOutcome(db, { name: "registration_completed", sourceKey: "" })).skipped, "invalid");
  const none = await db.$queryRaw`SELECT count(*)::int AS n FROM "AnalyticsEvent" WHERE "name" = 'registration_completed'`;
  assert.equal(none[0].n, 4, "only a, b, c and f were stored");
});

test("collection off means nothing is written", async () => {
  await db.$executeRawUnsafe(`UPDATE "Setting" SET "value" = 'false' WHERE "key" = 'analytics.enabled'`);
  store.clearConfigCache();
  assert.equal((await emit("event_registered", "rsvp_off", { at: "2027-03-14T10:00:00Z", req: cookies("d"), userId: "ux" })).skipped, "disabled");
  await db.$executeRawUnsafe(`UPDATE "Setting" SET "value" = 'true' WHERE "key" = 'analytics.enabled'`);
  store.clearConfigCache();
});

test("visitor to member: visitors count only after the steps before them, in order", async () => {
  const r = await funnels.funnelsReport(db, cfg(), range, null, {}, NOW);
  const f = find(r, "visitor_to_member");
  // visited: a b c d e f (6). opened /register: a, c (2). registered after that: a, c (2). f registered without the page, so is not counted. verified: a (1).
  assert.deepEqual(counts(f), [6, 2, 2, 1]);
  assert.equal(f.steps[1].rateFromPrevious, 2 / 6);
  assert.equal(f.steps[3].lost, 1);
  assert.equal(f.lowSample, true, "6 visitors is a small sample");
  assert.equal(f.steps[2].sourceTotal, 6, "six real accounts were created in the dates (the qa account is left out)");
  assert.equal(f.steps[2].trackedTotal, 4, "four registration events were recorded, including f who skipped the page step");
});

test("membership purchase funnel carries revenue and the channel of the first visit", async () => {
  const r = await funnels.funnelsReport(db, cfg(), range, null, {}, NOW);
  const f = find(r, "membership_purchase");
  assert.deepEqual(counts(f), [6, 1, 1, 1, 1]);
  assert.equal(f.revenueCents, 4900);
  assert.equal(f.otherCurrencyPayments, 0);
  const email = f.byChannel.find((c) => c.channel === "email");
  assert.deepEqual([email.entered, email.completed], [1, 1]);
  const direct = f.byChannel.find((c) => c.channel === "direct");
  assert.deepEqual([direct.entered, direct.completed], [3, 0]);
});

test("application and newsletter funnels", async () => {
  const r = await funnels.funnelsReport(db, cfg(), range, null, {}, NOW);
  assert.deepEqual(counts(find(r, "provider_application")), [6, 1, 1]);
  assert.deepEqual(counts(find(r, "ambassador_application")), [6, 0, 0], "a real zero: outcomes are recorded, nobody did it");
  assert.deepEqual(counts(find(r, "newsletter")), [6, 0]);
});

test("filters apply to the first visit, and the member funnel steps aside", async () => {
  const r = await funnels.funnelsReport(db, cfg(), range, null, { channel: "email" }, NOW);
  assert.deepEqual(counts(find(r, "membership_purchase")), [1, 1, 1, 1, 1]);
  const m = find(r, "member_activation");
  assert.deepEqual(counts(m), [null, null, null, null]);
  assert.match(m.note, /filters/);
  assert.equal(find(r, "visitor_to_member").steps[2].sourceTotal, null, "record counts are not split by visit details");
});

test("member activation counts accounts created in the dates from member records", async () => {
  await db.$executeRawUnsafe(`UPDATE "User" SET "emailVerified" = '2027-03-12T20:00:00Z' WHERE "id" IN ('ua','ub')`);
  await db.$executeRawUnsafe(`INSERT INTO "UserMembership" VALUES ('m1','ub','STRIPE','ACTIVE','2027-03-12T15:10:00Z'), ('m2','uc','STRIPE','INCOMPLETE','2027-03-13T14:10:00Z'), ('m3','ua','GIFT_CODE','ACTIVE','2027-03-12T16:00:00Z')`);
  const r = await funnels.funnelsReport(db, cfg(), range, null, {}, NOW);
  // Created in range, not test accounts: ua ub uc uf us ux = 6 (staff is a normal row here, as in the Overview).
  assert.deepEqual(counts(find(r, "member_activation")), [6, 2, 1, 1], "ua's gift membership is active but is not a Stripe membership, so it is not counted");
});

test("a period before outcomes were recorded is not available, never zero", async () => {
  const r = await funnels.funnelsReport(db, cfg(), { from: "2027-03-01", to: "2027-03-11" }, null, {}, NOW);
  const f = find(r, "visitor_to_member");
  assert.deepEqual(counts(f), [null, null, null, null], "no visits at all before Mar 12");
  assert.equal(f.steps[0].count.state, "unavailable");
});

test("steps older than the event retention are not available, and say so", async () => {
  const r = await funnels.funnelsReport(db, cfg({ eventRetentionDays: 7 }), range, null, {}, NOW);
  const f = find(r, "visitor_to_member");
  assert.equal(f.steps[0].count.value, 6, "visits themselves are kept longer");
  assert.equal(f.steps[1].count.value, null);
  assert.match(f.steps[1].note, /kept for a limited time/);
});

test("comparison period reports its own counts", async () => {
  const r = await funnels.funnelsReport(db, cfg(), { from: "2027-03-13", to: "2027-03-20" }, { from: "2027-03-12", to: "2027-03-12" }, {}, NOW);
  const f = find(r, "visitor_to_member");
  assert.deepEqual(f.steps.map((s) => s.previous.value), [2, 1, 1, 1], "Mar 12 had visitors a and b; only a opened /register");
});

test("conversion by channel, website campaign and referral code", async () => {
  const tz = "America/New_York";
  const cov = await funnels.loadOutcomeCoverage(db, tz);
  const av = camp.outcomeAvailability(range, cov);
  assert.equal(av.available, true);
  assert.match(av.note, /2027-03-12/, "outcomes began Mar 12, after the range starts, so the note says conversions are partial");
  const channels = await camp.attributionRows(db, "channel", range, tz, {}, av);
  const by = Object.fromEntries(channels.map((c) => [c.key, c]));
  assert.equal(by.organic_search.registrations, 1);
  assert.equal(by.email.memberships, 1);
  assert.equal(by.email.revenueCents, 4900);
  assert.equal(by.affiliate.registrations, 1);
  assert.equal(by.direct.registrations, 1, "f registered from a direct visit");
  assert.equal(by.direct.visitors, 3);
  assert.equal(by.direct.registrationRate, 33.3);
  const campaigns = await camp.attributionRows(db, "campaign", range, tz, {}, av);
  assert.deepEqual(campaigns.map((c) => c.key), ["spring-sale"]);
  const refs = await camp.attributionRows(db, "refCode", range, tz, {}, av);
  assert.equal(refs[0].key, "ab12cd", "codes are matched without regard to case");
});

test("a range before outcomes began shows visits with conversions not available", async () => {
  const av = camp.outcomeAvailability({ from: "2027-03-01", to: "2027-03-11" }, { startDay: "2027-03-12" });
  assert.equal(av.available, false);
  const none = camp.outcomeAvailability(range, { startDay: null });
  assert.equal(none.available, false);
  const rows = await camp.attributionRows(db, "channel", range, "America/New_York", {}, { available: false, note: null });
  assert.equal(rows[0].registrations, null);
  assert.equal(rows[0].registrationRate, null);
});

test("campaigns report: email sends, referral records and commissions come from their own records", async () => {
  await db.$executeRawUnsafe(`INSERT INTO "Campaign" VALUES ('cm1','Spring Sale','EMAIL','2027-03-12T13:00:00Z'), ('cm2','Push blast','PUSH','2027-03-12T13:00:00Z'), ('cm3','Quiet one','EMAIL','2027-03-14T13:00:00Z')`);
  await db.$executeRawUnsafe(`INSERT INTO "CampaignMetric" VALUES ('mt1','cm1',100,98,40,12,1)`);
  await db.$executeRawUnsafe(`INSERT INTO "AmbassadorProfile" VALUES ('amb1','ua','AB12CD')`);
  await db.$executeRawUnsafe(`INSERT INTO "Referral" VALUES ('rf1','amb1','AB12CD','2027-03-13T14:05:00Z')`);
  await db.$executeRawUnsafe(`INSERT INTO "AffiliateAssignment" VALUES ('aa1','ua')`);
  await db.$executeRawUnsafe(`INSERT INTO "CommissionLedger" VALUES ('l1','aa1','PENDING',12.50,'usd','2027-03-13T14:10:00Z'), ('l2','aa1','PAID',30.00,'usd','2027-03-13T14:10:00Z'), ('l3','aa1','PAID',99.00,'eur','2027-03-13T14:10:00Z')`);
  const r = await camp.campaignsReport(db, cfg(), range, null, {}, NOW);
  assert.deepEqual(r.emailCampaigns.map((c) => c.name), ["Quiet one", "Spring Sale"], "push campaigns are not email, newest first");
  const spring = r.emailCampaigns.find((c) => c.name === "Spring Sale");
  assert.deepEqual([spring.sent, spring.opened, spring.clicked, spring.unsubscribed], [100, 40, 12, 1]);
  assert.equal(spring.tag, "spring-sale");
  assert.equal(spring.siteVisits, 1);
  assert.equal(spring.siteMemberships, 1);
  const quiet = r.emailCampaigns.find((c) => c.name === "Quiet one");
  assert.equal(quiet.sent, null, "no metric row means not available, not 0");
  assert.equal(quiet.siteVisits, null);
  const aff = r.affiliates.find((a) => a.code === "ab12cd");
  assert.equal(aff.name, "Ann");
  assert.equal(aff.visits, 1);
  assert.equal(aff.referrals, 1);
  assert.equal(aff.trackedRegistrations, 1);
  assert.equal(aff.commissionPendingCents, 1250);
  assert.equal(aff.commissionPaidCents, 3000, "euro commissions are not added to dollars");
  assert.ok(r.notes.some((x) => /Cost per signup/.test(x)));
});

test("exports match what the reports show", async () => {
  const { funnelsTable, campaignsTable, isExportable } = await import(WT + "/src/lib/analytics/exports.ts");
  assert.equal(isExportable("funnels", "steps"), true);
  assert.equal(isExportable("campaigns", "nope"), false);
  const fr = await funnels.funnelsReport(db, cfg(), range, null, {}, NOW);
  const steps = funnelsTable("steps", fr);
  assert.equal(steps.rows.length, fr.funnels.reduce((a, f) => a + f.steps.length, 0));
  assert.equal(funnelsTable("channels", fr).rows.length > 0, true);
  const cr = await camp.campaignsReport(db, cfg(), range, null, {}, NOW);
  assert.equal(campaignsTable("affiliates", cr).rows.find((x) => x.code === "ab12cd").pending, 12.5);
  assert.equal(campaignsTable("email", cr).rows.length, 2);
});
