// Run: node --test tests/unit/metricool.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { METRICOOL_HASH, isMetricoolHost, isMetricoolPage, shouldReportToMetricool } from "../../src/lib/metricool.ts";

const ok = { consent: "granted", privacySignal: false, hostname: "fixernation.org", routeTemplate: "/" };

test("the tracking id is the one Metricool supplied", () => {
  assert.equal(METRICOOL_HASH, "16502bf46b752fda7c70c16b0623d211");
});

test("public marketing pages report, and only after a yes on the live site", () => {
  assert.equal(shouldReportToMetricool(ok), true);
  assert.equal(shouldReportToMetricool({ ...ok, hostname: "www.fixernation.org", routeTemplate: "/blog/[slug]" }), true);
  assert.equal(shouldReportToMetricool({ ...ok, routeTemplate: "/morning-boost/[slug]" }), true);
  assert.equal(shouldReportToMetricool({ ...ok, routeTemplate: "/join" }), true);
  assert.equal(shouldReportToMetricool({ ...ok, routeTemplate: "/books/[slug]" }), true);
});

test("no yes means nothing is sent: undecided, declined, or a privacy signal", () => {
  assert.equal(shouldReportToMetricool({ ...ok, consent: null }), false);
  assert.equal(shouldReportToMetricool({ ...ok, consent: "declined" }), false);
  assert.equal(shouldReportToMetricool({ ...ok, privacySignal: true }), false);
});

test("Preview, local and other sites never report, so test visits stay out of the brand's numbers", () => {
  for (const hostname of ["fixernationorg-git-development-johnfshaw-8504s-projects.vercel.app", "localhost", "fixernationeducation.com", "evil-fixernation.org", "fixernation.org.example.com", "", null, undefined]) {
    assert.equal(isMetricoolHost(hostname), false, String(hostname));
  }
});

test("private, account, community, wellness, sign-in, checkout, admin and marketplace pages never report", () => {
  const blocked = [
    "/account", "/account/billing", "/account/my-plan", "/account/checkin", "/account/reflections", "/account/focus", "/account/profile",
    "/dashboard", "/profile", "/network", "/network/messages", "/network/[id]", "/tune-your-brain", "/tune-your-brain/[game]",
    "/signin", "/register", "/redeem", "/forgot-password", "/reset-password", "/invite/[token]", "/unsubscribed", "/apply", "/apply/[id]",
    "/cart", "/market", "/market/cart", "/market/invite/[token]", "/market/[slug]", "/admin", "/admin/market", "/admin/contacts/[id]",
    "/api/health", "/design", "/ask-the-fixer", "/release-notes", "/developers", "/issues", "/404", "/500", "/_error", "/sitemap.xml",
  ];
  for (const p of blocked) assert.equal(isMetricoolPage(p), false, p);
  for (const p of [null, undefined, "", "/Blog"]) assert.equal(isMetricoolPage(p), false, String(p));
});

test("it is mounted once in the shared app and the content policy allows the tracker", () => {
  const app = readFileSync(new URL("../../src/pages/_app.tsx", import.meta.url), "utf8");
  assert.equal((app.match(/<MetricoolTracker \/>/g) || []).length, 1);
  const csp = readFileSync(new URL("../../next.config.js", import.meta.url), "utf8");
  assert.match(csp, /script-src [^"]*https:\/\/tracker\.metricool\.com/);
  assert.match(csp, /img-src [^"]*https:\/\/tracker\.metricool\.com/);
  assert.doesNotMatch(csp, /connect-src[^"]*metricool/);
});

test("the cookie and privacy pages say Metricool is used, only with consent", () => {
  const cookie = readFileSync(new URL("../../src/pages/cookie-policy.tsx", import.meta.url), "utf8");
  const privacy = readFileSync(new URL("../../src/pages/privacy.tsx", import.meta.url), "utf8");
  for (const [name, text] of [["cookie", cookie], ["privacy", privacy]]) {
    assert.match(text, /Metricool/, name);
    assert.doesNotMatch(text, /\u2014[^<]*Metricool|Metricool[^<]*\u2014/, name + " has no em dash in the new copy");
  }
  assert.match(cookie, /If you choose Allow analytics, we also use Metricool/);
  assert.match(privacy, /If you allow analytics, we also use Metricool/);
  assert.doesNotMatch(cookie, /These are our own cookies/);
});
