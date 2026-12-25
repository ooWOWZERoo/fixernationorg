// Run: node --test tests/unit/analytics-core.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig, DEFAULT_CONFIG, staleAfterMinutes, rowsToValues, isValidTimezone } from "../../src/lib/analytics/config.ts";
import { EVENTS, isClientEvent, cleanProps } from "../../src/lib/analytics/events.ts";
import {
  normalizePath, contentSlug, referrerHost, isInternalHost, cleanCampaign, classifyChannel,
  primaryLanguage, cleanGeo, screenBucket, isExcludedPath,
} from "../../src/lib/analytics/sanitize.ts";
import { isBotUserAgent, deviceCategory, browserFamily, osFamily } from "../../src/lib/analytics/device.ts";
import {
  isSessionActive, isCurrentlyActive, isEngagedSession, capEngagement, readCookie, isValidId,
} from "../../src/lib/analytics/session.ts";

// ── config ──────────────────────────────────────────────────────────────
test("collection is off and traffic expectation is 30 a day by default", () => {
  const c = parseConfig({});
  assert.equal(c.enabled, false);
  assert.equal(c.expectedDailyVisitors, 30);
  assert.equal(c.reportingTimezone, "America/New_York");
  assert.deepEqual(c, DEFAULT_CONFIG);
});

test("values are clamped into safe ranges and junk falls back to defaults", () => {
  const c = parseConfig({ heartbeatSeconds: "1", sessionInactivityMinutes: 9999, eventRetentionDays: "abc", expectedDailyVisitors: "0" });
  assert.equal(c.heartbeatSeconds, 15);
  assert.equal(c.sessionInactivityMinutes, 120);
  assert.equal(c.eventRetentionDays, 90);
  assert.equal(c.expectedDailyVisitors, 1);
});

test("active window always covers two missed heartbeats", () => {
  const c = parseConfig({ heartbeatSeconds: 60, activeWindowSeconds: 50 });
  assert.ok(c.activeWindowSeconds >= 125);
});

test("timezone must be real", () => {
  assert.equal(isValidTimezone("America/New_York"), true);
  assert.equal(isValidTimezone("Mars/Base"), false);
  assert.equal(parseConfig({ reportingTimezone: "Mars/Base" }).reportingTimezone, "America/New_York");
});

test("rows are read only from the analytics prefix", () => {
  assert.deepEqual(rowsToValues([{ key: "analytics.enabled", value: "true" }, { key: "site_logo_url", value: "x" }]), { enabled: "true" });
});

test("quiet stretches are judged against expected traffic", () => {
  assert.equal(staleAfterMinutes(30), 144);
  assert.equal(staleAfterMinutes(100000), 15);
  assert.equal(staleAfterMinutes(1), 1440);
});

// ── events ──────────────────────────────────────────────────────────────
test("outcome events are never accepted from the browser", () => {
  assert.equal(isClientEvent("page_view"), true);
  assert.equal(isClientEvent("purchase_completed"), false);
  assert.equal(isClientEvent("membership_activated"), false);
  assert.equal(isClientEvent("made_up"), false);
  assert.equal(EVENTS.purchase_completed.kind, "outcome");
});

test("only listed properties survive, with the right type", () => {
  assert.deepEqual(cleanProps("scroll_depth", { depth: 75.4, email: "a@b.c" }), { depth: 75 });
  assert.deepEqual(cleanProps("cta_click", { name: "  join-now  ", extra: 1 }), { name: "join-now" });
  assert.deepEqual(cleanProps("page_not_found", { path: "/secret" }), {});
  assert.deepEqual(cleanProps("scroll_depth", { depth: "75" }), {});
  assert.deepEqual(cleanProps("scroll_depth", null), {});
});

// ── paths ───────────────────────────────────────────────────────────────
test("queries and fragments are stripped from paths", () => {
  assert.equal(normalizePath("/join?ref=ABC&promo=X#top"), "/join");
  assert.equal(normalizePath("/blog/[slug]"), "/blog/[slug]");
  assert.equal(normalizePath("/about/"), "/about");
});

test("private and token pages are never tracked", () => {
  for (const p of ["/admin", "/admin/users", "/account/checkin", "/account/reflections", "/network/messages/abc",
    "/invite/tok123", "/market/invite/tok123", "/market/invite/[token]", "/reset-password", "/api/cron", "/unsubscribed", "/account/focus"]) {
    assert.equal(normalizePath(p), null, p);
  }
  assert.equal(isExcludedPath("/administrator-guide"), false);
  assert.equal(normalizePath("/about"), "/about");
});

test("odd path shapes are rejected", () => {
  for (const p of ["https://evil.test/", "/a b", "/<script>", "//x", "/a/../b", "x", 5, null, "/" + "a".repeat(200)]) {
    assert.equal(normalizePath(p), null, String(p));
  }
});

test("content slugs are kept only for approved public content", () => {
  assert.equal(contentSlug("/blog/[slug]", "Five-Habits"), "five-habits");
  assert.equal(contentSlug("/issues/[slug]", "grief"), null);
  assert.equal(contentSlug("/profile/[username]", "jane"), null);
  assert.equal(contentSlug("/blog/[slug]", "a b@c.com"), null);
});

// ── referrers, campaigns, channels ──────────────────────────────────────
test("referrer keeps only the host", () => {
  assert.equal(referrerHost("https://www.google.com/search?q=secret+thing"), "google.com");
  assert.equal(referrerHost("android-app://com.x"), null);
  assert.equal(referrerHost(""), null);
  assert.equal(referrerHost("not a url"), null);
});

test("own sites are not a referral", () => {
  assert.equal(isInternalHost("fixernation.org", "fixernation.org"), true);
  assert.equal(isInternalHost("trial.fixernation.org", null), true);
  assert.equal(isInternalHost("google.com", "fixernation.org"), false);
});

test("campaign fields keep plain labels and drop anything else", () => {
  const c = cleanCampaign({ source: "Newsletter", medium: "email", campaign: "spring-2027", content: "a@b.com", term: "x".repeat(100), ref: "AB12CD", promo: "bad code!" });
  assert.equal(c.source, "newsletter");
  assert.equal(c.content, null);
  assert.equal(c.term, null);
  assert.equal(c.refCode, "AB12CD");
  assert.equal(c.promoCode, null);
});

test("channels", () => {
  const c = (o) => cleanCampaign(o);
  assert.equal(classifyChannel(c({}), null), "direct");
  assert.equal(classifyChannel(c({}), "google.com"), "organic_search");
  assert.equal(classifyChannel(c({}), "l.facebook.com"), "organic_social");
  assert.equal(classifyChannel(c({}), "t.company.com"), "referral");
  assert.equal(classifyChannel(c({}), "someblog.example"), "referral");
  assert.equal(classifyChannel(c({ source: "list", medium: "email" }), null), "email");
  assert.equal(classifyChannel(c({ source: "google", medium: "cpc" }), "google.com"), "paid_search");
  assert.equal(classifyChannel(c({ source: "facebook", medium: "paid-social" }), null), "paid_social");
  assert.equal(classifyChannel(c({ ref: "AB12CD" }), "google.com"), "affiliate");
  assert.equal(classifyChannel(c({ source: "heycatch", campaign: "a" }), null), "other_campaign");
});

test("language, geo and screen size are coarse", () => {
  assert.equal(primaryLanguage("en-US,en;q=0.9"), "en");
  assert.equal(primaryLanguage(undefined), null);
  assert.deepEqual(cleanGeo("us", "ny"), { country: "US", region: "NY" });
  assert.deepEqual(cleanGeo("zz9", "ny"), { country: null, region: null });
  assert.equal(screenBucket(390), "small");
  assert.equal(screenBucket(800), "medium");
  assert.equal(screenBucket(1440), "large");
  assert.equal(screenBucket(-1), null);
});

// ── devices and bots ────────────────────────────────────────────────────
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

test("bots and empty agents are excluded, real browsers are not", () => {
  assert.equal(isBotUserAgent(IPHONE), false);
  assert.equal(isBotUserAgent(CHROME), false);
  assert.equal(isBotUserAgent("Googlebot/2.1 (+http://www.google.com/bot.html)"), true);
  assert.equal(isBotUserAgent("Mozilla/5.0 HeadlessChrome/126.0.0.0"), true);
  assert.equal(isBotUserAgent("curl/8.0"), true);
  assert.equal(isBotUserAgent(""), true);
  assert.equal(isBotUserAgent(undefined), true);
});

test("device, browser and OS families", () => {
  assert.equal(deviceCategory(IPHONE), "mobile");
  assert.equal(deviceCategory(IPAD), "tablet");
  assert.equal(deviceCategory(CHROME), "desktop");
  assert.equal(browserFamily(CHROME), "Chrome");
  assert.equal(browserFamily(IPHONE), "Safari");
  assert.equal(osFamily(IPHONE), "iOS");
  assert.equal(osFamily(CHROME), "Windows");
});

// ── sessions and live window ────────────────────────────────────────────
const MIN = 60_000;
test("a session lapses after the inactivity window", () => {
  const now = 1_000_000_000;
  assert.equal(isSessionActive(now - 29 * MIN, now, 30), true);
  assert.equal(isSessionActive(now - 31 * MIN, now, 30), false);
});

test("a visitor is live only inside the 90 second window", () => {
  const now = 1_000_000_000;
  assert.equal(isCurrentlyActive(now - 89_000, now, 90), true);
  assert.equal(isCurrentlyActive(now - 91_000, now, 90), false);
});

test("engaged session rule and engagement cap", () => {
  assert.equal(isEngagedSession(9_999, 1), false);
  assert.equal(isEngagedSession(10_000, 1), true);
  assert.equal(isEngagedSession(0, 2), true);
  assert.equal(capEngagement(99 * MIN), 30 * MIN);
  assert.equal(capEngagement(-5), 0);
  assert.equal(capEngagement("5"), 0);
});

test("cookie parsing and id shape", () => {
  assert.equal(readCookie("a=1; fn_vid=abc; b=2", "fn_vid"), "abc");
  assert.equal(readCookie(undefined, "fn_vid"), null);
  assert.equal(isValidId("3b241101-e2bb-4255-8caf-4136c566a962"), true);
  assert.equal(isValidId("nope"), false);
});

// ── exclusions ──────────────────────────────────────────────────────────
import { isTestAccountEmail, rateLimited } from "../../src/lib/analytics/exclusions.ts";

test("test accounts are recognized, real members are not", () => {
  assert.equal(isTestAccountEmail("member@fixernation-preview.test"), true);
  assert.equal(isTestAccountEmail("qa-member@fixernation.org"), true);
  assert.equal(isTestAccountEmail("QA-Admin@fixernation.org"), true);
  assert.equal(isTestAccountEmail("jane@example.com"), false);
  assert.equal(isTestAccountEmail("qa-fan@example.com"), false);
  assert.equal(isTestAccountEmail(undefined), false);
});

test("one client cannot flood a server instance, and the window resets", () => {
  const key = "k-" + Math.random();
  let blockedAt = -1;
  for (let i = 1; i <= 300; i += 1) if (rateLimited(key, 1_000_000) && blockedAt < 0) blockedAt = i;
  assert.equal(blockedAt, 241);
  assert.equal(rateLimited(key, 1_000_000 + 61_000), false);
  assert.equal(rateLimited("someone-else", 1_000_000), false);
});
