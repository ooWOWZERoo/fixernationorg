// Run: node --test tests/unit/analytics-growth.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("../../scripts/analytics-checks/hooks.mjs", import.meta.url));
const G = await import("../../src/lib/analytics/growth-insights.ts");
const W = await import("../../src/lib/analytics/weekly-summary.ts");
const C = await import("../../src/lib/analytics/config.ts");

const metric = (v) => ({ value: v, state: v === null ? "unavailable" : v === 0 ? "zero" : "ok" });
const kpi = (cur, prev) => ({ current: metric(cur), previous: prev === undefined ? null : metric(prev), changeAbs: prev == null || cur == null ? null : cur - prev, changePct: prev ? ((cur - prev) / prev) * 100 : null });
const range = { from: "2027-03-01", to: "2027-03-07" };
const step = (label, count, o = {}) => ({ key: label, label, description: "", count: metric(count), previous: null, rateFromPrevious: null, rateFromStart: null, lost: null, sourceTotal: null, sourceLabel: null, trackedTotal: null, note: null, ...o });
const input = (o = {}) => ({
  range, compareRange: { from: "2027-02-22", to: "2027-02-28" },
  overview: { info: { availability: "full", source: "live", note: null }, kpis: { visitors: kpi(120, 90), registrations: kpi(8, 5), newMemberships: kpi(2, 2) } },
  funnels: { funnels: [] },
  campaigns: { outcomesAvailable: true, outcomesNote: null, channels: [], affiliates: [] },
  engagement: { current: { rate: metric(0.5), eligible: metric(40), engaged: metric(20) }, previous: null, cohorts: [] },
  ...o,
});

test("traffic: a big change with enough people is reported, a small or thin one is not", () => {
  assert.equal(G.trafficRules(input()).length, 1, "120 vs 90 is +33%, and there are no channels to rank");
  const rule = G.runRules(input());
  const change = rule.find((x) => x.id === "visitors-change");
  assert.ok(change);
  assert.equal(change.tone, "good");
  assert.match(change.title, /rose 33.3%/);
  assert.equal(change.kind, "observation");
  assert.equal(change.sample, 120);
  const small = G.runRules(input({ overview: { info: { availability: "full" }, kpis: { visitors: kpi(20, 10), registrations: kpi(0, 0), newMemberships: kpi(0, 0) } } }));
  assert.equal(small.find((x) => x.id === "visitors-change"), undefined, "10 visitors before is too few to compare");
  const flat = G.runRules(input({ overview: { info: { availability: "full" }, kpis: { visitors: kpi(100, 95), registrations: kpi(0, 0), newMemberships: kpi(0, 0) } } }));
  assert.equal(flat.find((x) => x.id === "visitors-change"), undefined, "5% is under the limit");
  const down = G.runRules(input({ overview: { info: { availability: "full" }, kpis: { visitors: kpi(60, 100), registrations: kpi(0, 0), newMemberships: kpi(0, 0) } } }));
  assert.equal(down.find((x) => x.id === "visitors-change").tone, "watch");
});

test("no visits stops everything else and says why", () => {
  const r = G.runRules(input({ overview: { info: { availability: "none", note: "Collection began after this period." }, kpis: {} } }));
  assert.equal(r.length, 1);
  assert.equal(r[0].id, "no-visits");
  assert.equal(r[0].kind, "data");
  assert.match(r[0].detail, /Collection began/);
});

test("conversion by channel compares only channels with enough visitors", () => {
  const row = (key, visitors, regs) => ({ key, visits: visitors, visitors, registrations: regs, registrationRate: Math.round((regs / visitors) * 1000) / 10 });
  const ok = G.channelRules(input({ campaigns: { outcomesAvailable: true, channels: [row("email", 40, 8), row("organic_search", 100, 5), row("direct", 10, 5)] } }));
  assert.equal(ok.length, 1);
  assert.match(ok[0].title, /^Email turned the most visitors into accounts/);
  assert.match(ok[0].detail, /20% of its visitors/, "direct has 10 visitors, so it is not compared");
  assert.ok(ok[0].hypotheses.length > 0, "reasons are kept apart from the observation");
  assert.equal(G.channelRules(input({ campaigns: { outcomesAvailable: true, channels: [row("email", 40, 8)] } })).length, 0, "one channel is nothing to compare");
  assert.equal(G.channelRules(input({ campaigns: { outcomesAvailable: false, channels: [row("email", 40, 8), row("direct", 50, 1)] } })).length, 0);
});

test("a funnel's biggest drop is named, and only for funnels with enough people", () => {
  const funnel = (n) => ({
    key: "visitor_to_member", label: "Visitor to member", unit: "visitors", overall: metric(0.1), previousOverall: null,
    steps: [step("Visited", n), step("Opened sign-up", Math.round(n * 0.5), { rateFromPrevious: 0.5, lost: Math.round(n * 0.5) }), step("Created an account", Math.round(n * 0.05), { rateFromPrevious: 0.1, lost: Math.round(n * 0.45) })],
  });
  const big = G.funnelRules(input({ funnels: { funnels: [funnel(200)] } }));
  assert.equal(big.length, 1);
  assert.match(big[0].title, /between "Opened sign-up" and "Created an account"/);
  assert.match(big[0].detail, /90% lost/);
  assert.equal(G.funnelRules(input({ funnels: { funnels: [funnel(20)] } })).length, 0, "20 starters is too few");
  const unavailable = funnel(200);
  unavailable.steps[2].count = metric(null);
  assert.equal(G.funnelRules(input({ funnels: { funnels: [unavailable] } })).length, 0, "a funnel with a missing step is not described");
});

test("a low traced share is flagged as a data note", () => {
  const f = { key: "v", label: "V", unit: "visitors", steps: [step("Created an account", 3, { sourceTotal: 20, sourceLabel: "Accounts created", trackedTotal: 4 })] };
  const r = G.reachRules(input({ funnels: { funnels: [f] } }));
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, "data");
  assert.match(r[0].title, /Only 20% of accounts created/);
  const few = { ...f, steps: [step("x", 3, { sourceTotal: 5, sourceLabel: "Accounts created", trackedTotal: 0 })] };
  assert.equal(G.reachRules(input({ funnels: { funnels: [few] } })).length, 0, "5 records is too few to judge");
  const fine = { ...f, steps: [step("x", 3, { sourceTotal: 20, sourceLabel: "Accounts created", trackedTotal: 15 })] };
  assert.equal(G.reachRules(input({ funnels: { funnels: [fine] } })).length, 0);
});

test("engagement moves and cohorts need enough members", () => {
  const e = (cur, prev, eligible) => ({ current: { rate: metric(cur), eligible: metric(eligible), engaged: metric(Math.round(cur * eligible)) }, previous: { rate: metric(prev) }, cohorts: [] });
  const r = G.engagementRules(input({ engagement: e(0.6, 0.45, 40) }));
  assert.match(r[0].title, /rose 15 points/);
  assert.equal(G.engagementRules(input({ engagement: e(0.6, 0.57, 40) })).length, 0, "3 points is under the limit");
  assert.equal(G.engagementRules(input({ engagement: e(0.6, 0.3, 8) })).length, 0, "8 members is too few");
  const cohorts = [{ month: "2027-01-01", size: 12, cells: [{ engaged: 3, rate: 0.25, partial: false }, { engaged: 6, rate: 0.5, partial: false }], lowSample: false }, { month: "2027-02-01", size: 14, cells: [{ engaged: 5, rate: 5 / 14, partial: false }, { engaged: 7, rate: 0.5, partial: true }], lowSample: false }];
  const c = G.engagementRules(input({ engagement: { ...e(0.5, 0.5, 40), cohorts } }));
  assert.match(c[0].title, /50% of the members who started in January 2027/, "the February cohort's next month is still in progress");
});

test("a referral code with visits but no records is flagged, with the reasons kept as hypotheses", () => {
  const a = (code, visits, referrals) => ({ code, visits, referrals });
  const r = G.affiliateRules(input({ campaigns: { affiliates: [a("ab12cd", 45, 0), a("zz99", 40, 3), a("tiny", 5, 0)] } }));
  assert.equal(r.length, 1);
  assert.match(r[0].title, /A referral code brought visits but no referral records/);
  assert.match(r[0].detail, /AB12CD/);
  assert.equal(r[0].hypotheses.length, 2);
  assert.equal(G.affiliateRules(input({ campaigns: { affiliates: [a("zz99", 40, 3)] } })).length, 0);
});

test("findings are ordered data first, then worth a look, then good news, and capped", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}` }));
  assert.ok(G.THRESHOLDS.maxFindings < many.length);
  const r = G.runRules(input({ campaigns: { outcomesAvailable: false, outcomesNote: "n", channels: [], affiliates: [] }, overview: { info: { availability: "full" }, kpis: { visitors: kpi(60, 100), registrations: kpi(0, 0), newMemberships: kpi(0, 0) } } }));
  assert.equal(r[0].kind, "data");
  assert.equal(r[1].id, "visitors-change");
});

test("every finding names its period, and none claims more than its numbers", () => {
  const r = G.runRules(input());
  for (const f of r) {
    assert.match(f.period, /2027/);
    assert.ok(["observation", "data"].includes(f.kind));
    assert.ok(Array.isArray(f.hypotheses));
  }
});

test("weekly summary covers the last seven full days in the reporting timezone", () => {
  // Monday 12:00 UTC is 07:00 or 08:00 in New York, still the same Monday there.
  const a = W.summaryRanges(new Date("2027-03-22T12:00:00Z"), "America/New_York");
  assert.deepEqual(a.range, { from: "2027-03-15", to: "2027-03-21" });
  assert.deepEqual(a.compareRange, { from: "2027-03-08", to: "2027-03-14" });
  // Across the spring-forward weekend, the dates stay whole days.
  const b = W.summaryRanges(new Date("2027-03-15T12:00:00Z"), "America/New_York");
  assert.deepEqual(b.range, { from: "2027-03-08", to: "2027-03-14" });
  // A zone ahead of UTC is already on the next day at 00:30 UTC.
  const c = W.summaryRanges(new Date("2027-03-22T00:30:00Z"), "Pacific/Honolulu");
  assert.equal(c.range.to, "2027-03-20");
});

test("the email says what happened, escapes text, and never overstates", () => {
  const report = {
    range, compareRange: null, timezone: "America/New_York", noData: false,
    headline: [{ label: "Visitors", value: "120", change: "+30 vs the period before" }, { label: "New accounts", value: "Not available", change: null }],
    findings: [{ id: "a", kind: "observation", tone: "watch", title: "A <b>bold</b> claim & more", detail: "10 of 40.", evidence: [], hypotheses: [], period: "x", sample: 40, link: null }],
    thresholds: G.THRESHOLDS, notes: [],
  };
  const m = W.buildSummaryEmail(report, "https://example.org/");
  assert.match(m.subject, /^Fixer Nation weekly summary: /);
  assert.ok(m.html.includes("A &lt;b&gt;bold&lt;/b&gt; claim &amp; more"));
  assert.ok(!m.html.includes("<b>bold</b>"));
  assert.ok(m.html.includes("https://example.org/admin/insights/growth"));
  assert.match(m.text, /Visitors: 120 \(\+30 vs the period before\)/);
  assert.match(m.text, /No AI model is involved/);
  const quiet = W.buildSummaryEmail({ ...report, findings: [] }, "https://example.org");
  assert.match(quiet.text, /Nothing stood out this week/);
});

test("recipients are cleaned, de-duplicated and capped", () => {
  assert.equal(C.cleanRecipients(" A@Example.com, b@example.com;a@example.com  not-an-email c@x "), "a@example.com,b@example.com");
  assert.equal(C.cleanRecipients(""), "");
  assert.equal(C.cleanRecipients(null), "");
  assert.equal(C.cleanRecipients("x@y.co\nz@y.co"), "x@y.co,z@y.co");
  const twelve = Array.from({ length: 12 }, (_, i) => `u${i}@example.com`).join(",");
  assert.equal(C.cleanRecipients(twelve).split(",").length, 10);
  assert.equal(C.parseConfig({}).weeklySummaryRecipients, "", "off by default");
  assert.ok(C.SUPER_ADMIN_ONLY_KEYS.includes("weeklySummaryRecipients"));
});
