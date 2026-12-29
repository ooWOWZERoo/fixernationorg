// The launch gate, the drills and everything that waits for them (SP-M5h). No database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadServer, loadTs } from "./_market-load.mjs";

const gate = await loadTs("src/lib/market/gate-core.ts");
const drills = await loadTs("src/lib/market/drills-core.ts");
const flags = await loadTs("src/lib/market/flags-core.ts");
const policy = await loadTs("src/lib/market/policy-core.ts");

const PROD = { vercelEnv: "production", prodUnlock: "1" };
const GATED = ["market.checkoutEnabled", "market.bookingEnabled", "market.headerLink"];
const taxOn = flags.parseFlagRows([{ key: "market.automaticTax", value: "1" }], PROD);

// ---- The switches ----

test("on production every gated switch is refused while even one item isn't signed", () => {
  for (const key of GATED) {
    for (const missing of [1, 2, 3, 4, 5, 6]) assert.match(flags.refuseFlagChange(key, "1", taxOn, PROD, [missing]) ?? "", new RegExp("Still missing: " + missing), key);
    assert.match(flags.refuseFlagChange(key, "1", taxOn, PROD) ?? "", /all six launch gate items/, key + ": not asking counts as nothing signed");
    assert.equal(flags.refuseFlagChange(key, "1", taxOn, PROD, []), null);
    assert.equal(flags.refuseFlagChange(key, "0", taxOn, PROD, [1, 2, 3, 4, 5, 6]), null, "turning off is never refused");
    assert.equal(flags.refuseFlagChange(key, "1", taxOn, { vercelEnv: "preview" }), null);
    assert.equal(flags.needsLaunchGate(key, "1", PROD), true);
  }
  assert.deepEqual([...flags.GATED_FLAGS].sort(), [...GATED].sort());
  for (const [key, value] of [["market.enabled", "1"], ["market.automaticTax", "1"], ["market.stripeMode", "test"]]) assert.equal(flags.needsLaunchGate(key, value, PROD), false);
  assert.match(flags.refuseFlagChange("market.checkoutEnabled", "1", flags.parseFlagRows([], PROD), PROD, []), /automatic tax/, "the older rules stay");
});

test("the header link is off by default, and needs the market and the production unlock as well", () => {
  const on = (keys, env) => flags.isHeaderLinkFor(flags.parseFlagRows(keys.map((key) => ({ key, value: "1" })), env), env);
  assert.equal(on([], PROD), false);
  assert.equal(on(["market.enabled"], PROD), false);
  assert.equal(on(["market.headerLink"], PROD), false);
  assert.equal(on(["market.enabled", "market.headerLink"], { vercelEnv: "production" }), false);
  assert.equal(on(["market.enabled", "market.headerLink"], PROD), true);
});

// ---- Sign-offs ----

const sign = (seq, item, status = "SIGNED", environment = "production") => ({ seq, item, status, environment });
const all = [1, 2, 3, 4, 5, 6].map((n) => sign(n, n));

test("the latest row counts: withdrawn is missing, and signing again brings it back", () => {
  assert.deepEqual(gate.unsignedItems([], "production"), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(gate.unsignedItems(all, "production"), []);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.deepEqual(gate.unsignedItems(all.filter((r) => r.item !== n), "production"), [n]);
  const taken = [...all, sign(7, 4, "WITHDRAWN")];
  assert.deepEqual(gate.unsignedItems(taken, "production"), [4]);
  assert.deepEqual(gate.unsignedItems([...taken].reverse(), "production"), [4], "whatever order they come in");
  assert.deepEqual(gate.unsignedItems([...taken, sign(8, 4)], "production"), []);
});

test("a Preview sign-off never counts on production", () => {
  const preview = all.map((r) => ({ ...r, environment: "preview" }));
  assert.deepEqual(gate.unsignedItems(preview, "production"), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(gate.unsignedItems([...all, sign(9, 2, "WITHDRAWN", "preview")], "production"), [], "and a Preview withdrawal doesn't undo one either");
});

// ---- Clean days ----

const run = (seq, day, over = {}) => ({ seq, ranAt: new Date(Date.UTC(2026, 1, 1) + seq * 1000), day, failed: false, incomplete: false, stripeSimulated: false, varianceCount: 0, unbalancedCount: 0, unconfirmedCount: 0, testProblemCount: 0, ...over });

test("only a finished, real check with no problem at all is clean", () => {
  assert.equal(gate.runProblem(run(1, "2026-01-01")), null);
  for (const k of ["failed", "incomplete", "stripeSimulated"]) assert.ok(gate.runProblem(run(1, "2026-01-01", { [k]: true })), k);
  for (const k of ["varianceCount", "unbalancedCount", "unconfirmedCount", "testProblemCount"]) assert.match(gate.runProblem(run(1, "2026-01-01", { [k]: 1 })), /^1 problem$/, k);
});

test("clean days are counted back from yesterday, and every gap or bad day stops it", () => {
  const days = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"];
  const runs = days.map((d, i) => run(i + 1, d));
  const count = (rows, y = "2026-01-05") => { const s = gate.cleanStreak(rows, y); return [s.days, s.from, s.to, s.stop.day]; };
  assert.deepEqual(count(runs), [5, "2026-01-01", "2026-01-05", "2025-12-31"]);
  for (const bad of [{ incomplete: true }, { failed: true }, { stripeSimulated: true }, { varianceCount: 1 }]) assert.deepEqual(count(runs.map((r) => (r.day === "2026-01-03" ? { ...r, ...bad } : r))), [2, "2026-01-04", "2026-01-05", "2026-01-03"]);
  assert.deepEqual(count(runs.filter((r) => r.day !== "2026-01-03")), [2, "2026-01-04", "2026-01-05", "2026-01-03"], "a day with no check");
  assert.deepEqual(count(runs, "2026-01-06"), [5, "2026-01-01", "2026-01-05", "2025-12-31"], "yesterday may still be waiting for tonight");
  assert.equal(count(runs, "2026-01-07")[0], 0, "but no more than that");
  // The latest try of a day decides, both ways.
  assert.equal(count([...runs, run(9, "2026-01-03", { incomplete: true })])[0], 2);
  assert.equal(count([run(9, "2026-01-03"), ...runs.map((r) => (r.day === "2026-01-03" ? { ...r, failed: true } : r))])[0], 5);
  assert.equal(count([...runs, run(10, null, { failed: true })])[0], 5, "a longer range isn't a day");
  // Latest means started last. A slow check that was saved later doesn't replace a newer one.
  const slow = { ...run(20, "2026-01-03"), ranAt: run(5, null).ranAt }, newer = run(19, "2026-01-03", { varianceCount: 1 });
  for (const rows of [[newer, slow], [slow, newer]]) assert.deepEqual(count([...runs, ...rows]), [2, "2026-01-04", "2026-01-05", "2026-01-03"]);
  assert.equal(count([...runs, { ...run(21, "2026-01-03"), ranAt: newer.ranAt }, newer])[0], 5, "started in the same moment: the one saved last");
  assert.deepEqual(count([]), [0, null, null, "2026-01-04"]);
});

// ---- Drills ----

test("a drill passes on real Stripe only, in test or live mode, and a failure always counts", () => {
  const d = (seq, result, over = {}) => ({ seq, drill: "D1", result, simulated: false, stripeMode: "test", ...over });
  const s = (...rows) => drills.drillStanding(rows, "D1");
  assert.equal(s(), "not_run");
  assert.equal(s({ ...d(1, "PASS"), drill: "D2" }), "not_run");
  assert.equal(s(d(1, "PASS")), "passed");
  assert.equal(s(d(1, "PASS", { simulated: true })), "only_simulated");
  assert.equal(s(d(1, "PASS", { stripeMode: "simulated" })), "only_simulated");
  assert.equal(s(d(1, "PASS", { stripeMode: "live" })), "passed");
  assert.equal(s(d(1, "PASS", { stripeMode: "live", simulated: true })), "only_simulated");
  assert.equal(s(d(1, "PASS", { stripeMode: "something" })), "only_simulated");
  assert.equal(s(d(1, "PASS", { stripeMode: "live" }), d(2, "FAIL", { stripeMode: "live" })), "failed");
  assert.equal(s(d(1, "PASS"), d(2, "FAIL", { simulated: true })), "failed");
  assert.equal(s(d(2, "PASS"), d(1, "FAIL")), "passed");
  assert.equal(s(d(3, "PASS", { simulated: true }), d(2, "FAIL")), "failed");
  assert.deepEqual(drills.DRILL_IDS, ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "D10", "D11", "D12"]);
});

// ---- The six items ----

const NOW = new Date("2026-02-01T12:00:00Z");
const seller = (over = {}) => ({ id: "s1", displayName: "Fence Co", acceptedLatest: true, detailsSubmitted: true, transfersActive: true, requirementsDue: 0, simulated: false, hasAccount: true, syncedAt: NOW, ...over });
const passes = (...ids) => ids.map((drill, i) => ({ seq: i, drill, result: "PASS", simulated: false, stripeMode: "test" }));
const facts = (over = {}) => ({
  now: NOW, production: false, drills: passes("D1", "D2", "D3", "D4", "D11"), reconcileDays: 14, streak: { days: 14, from: "a", to: "b", stop: { day: "x", why: "no check was run" } },
  streakHas: { refund: true, lostDispute: true, booking: true }, keyMode: "live", probes: { connect: "enabled", tax: "enabled" },
  documents: { sellerAgreement: { version: 2, usable: true }, buyerTerms: { version: 3, usable: true } }, orders: { total: 4, withoutAcceptance: 0 }, features: [], sellers: [seller()], ...over,
});
const states = (over) => gate.gateEvidence(facts(over)).map((e) => e.state);
const state = (item, over) => gate.gateEvidence(facts(over)).find((e) => e.item === item);

test("each item goes red for each thing it needs", () => {
  assert.deepEqual(states(), ["met", "met", "not_met", "met", "met", "met"]);
  assert.deepEqual(states({ production: true }), ["met", "met", "met", "met", "met", "met"]);
  const red = (item, over) => assert.equal(state(item, over).state, "not_met", item + " " + JSON.stringify(over));
  for (const d of ["D1", "D2", "D3", "D4"]) red(1, { drills: facts().drills.filter((x) => x.drill !== d) });
  red(2, { reconcileDays: null });
  red(2, { streak: { ...facts().streak, days: 13 } });
  for (const k of ["refund", "lostDispute", "booking"]) red(2, { streakHas: { ...facts().streakHas, [k]: false } });
  const prod = { production: true };
  red(3, { ...prod, keyMode: "test" });
  red(3, { ...prod, probes: null });
  red(3, { ...prod, probes: { connect: "unknown", tax: "enabled" } });
  red(3, { ...prod, probes: { connect: "enabled", tax: "not_enabled" } });
  red(4, { documents: { ...facts().documents, sellerAgreement: null } });
  red(4, { documents: { ...facts().documents, sellerAgreement: { version: 2, usable: false } } });
  red(4, { documents: { ...facts().documents, buyerTerms: null } });
  red(4, { documents: { ...facts().documents, buyerTerms: { version: 3, usable: false } } });
  red(4, { sellers: [] });
  red(4, { sellers: [seller(), seller({ acceptedLatest: false })] });
  red(4, { orders: { total: 4, withoutAcceptance: 1 } });
  red(5, { drills: passes("D1") });
  red(5, { ...prod, drills: [{ ...passes("D11")[0], result: "FAIL" }] });
  red(6, { sellers: [] });
  for (const gap of [{ hasAccount: false }, { simulated: true }, { detailsSubmitted: false }, { transfersActive: false }, { requirementsDue: 1 }, { syncedAt: null }, { syncedAt: new Date(NOW - 86_400_001) }]) red(6, { sellers: [seller(), seller(gap)] });
});

test("on production a live pass counts, a failure blocks, and the rest asks for the Preview proof", () => {
  const live = (...ids) => passes(...ids).map((d) => ({ ...d, stripeMode: "live" }));
  const at = (item, drills) => state(item, { production: true, drills });
  const all = at(1, live("D1", "D2", "D3", "D4"));
  assert.deepEqual([all.state, all.needsReference, all.checks.map((c) => c.state)], ["met", false, ["met", "met", "met", "met"]]);
  const some = at(1, live("D1", "D2"));
  assert.deepEqual([some.state, some.needsReference, some.checks.map((c) => c.state)], ["met", true, ["met", "met", "typed", "typed"]]);
  assert.equal(at(1, [...live("D1", "D2", "D3"), { ...live("D4")[0], result: "FAIL" }]).state, "not_met");
  assert.equal(at(1, live("D1").map((d) => ({ ...d, simulated: true }))).checks[0].state, "typed");
  assert.deepEqual([at(5, live("D11")).needsReference, at(5, []).needsReference], [false, true]);
});

test("a policy value that a feature needs turns item 4 red until it's set", () => {
  const always = ["disputes.lossBearer", "disputes.reversalTiming", "disputes.sellerEvidenceHours", "disputes.submitBufferHours", "protection.windowDays", "protection.claimCap", "protection.shortfallPayer", "cases.sellerResponseHours", "launch.reconcileDays"];
  const off = { autoCancelOn: false, termsReserve: false, termsNewSellerWait: false, categoryNeedsCredential: false };
  const needs = (set, over = {}) => gate.policyNeeds({ set: new Set(set), ...off, ...over });
  const missing = (...a) => needs(...a).flatMap((f) => f.missing);
  assert.deepEqual(missing(always), []);
  assert.equal(state(4, { features: needs(always) }).state, "met");
  for (const key of always) {
    assert.deepEqual(missing(always.filter((k) => k !== key)), [key]);
    assert.equal(state(4, { features: needs(always.filter((k) => k !== key)) }).state, "not_met", key);
  }
  assert.deepEqual(missing(always, { termsReserve: true }), ["reserves.newSellerBps", "reserves.releaseDays"]);
  assert.deepEqual(missing(always, { termsNewSellerWait: true }), ["holds.newSellerDays"]);
  assert.deepEqual(missing(always, { categoryNeedsCredential: true }), ["badges.types", "badges.expiryRule"]);
  assert.deepEqual(missing(always, { autoCancelOn: true }), ["sla.autoCancel", "sla.cancelGraceHours"]);
  // A feature that was only half set up counts as wanted.
  const known = Object.keys(policy.POLICY_DEFS);
  for (const f of needs(known)) assert.deepEqual([f.missing, f.enabled], [[], f.feature === "Canceling overdue orders" ? false : true], f.feature);
  assert.deepEqual(missing([...always, "returns.windowDays"]), ["returns.shippingPayer", "returns.restockingFeeBps"]);
  assert.deepEqual(missing([...always, "reviews.sellerReply"]), ["reviews.windowDays", "reviews.premoderate", "reviews.editWindowDays"]);
  // Every key it can ask for is one the Policy page has.
  for (const f of gate.policyNeeds({ set: new Set(["returns.windowDays", "reviews.sellerReply", "reports.priorityThreshold", "scorecard.metrics", "inform.salesCount"]), autoCancelOn: true, termsReserve: true, termsNewSellerWait: true, categoryNeedsCredential: true })) for (const k of f.missing) assert.ok(known.includes(k), k);
});

test("what a person has to type when signing, and that red evidence can't be signed", () => {
  const input = { evidence: "I read the report.", reference: "https://preview.example/x", rollbackTarget: "dpl_123" };
  const no = (item, over, change = {}) => gate.signProblem(state(item, over), { ...input, ...change });
  const prod = { production: true, drills: [] };
  assert.match(no(1, { drills: [] }), /can't be signed yet: D1 hasn't been run/);
  assert.match(no(1, {}, { evidence: "   ok    " }), /at least 10/);
  assert.equal(no(1, {}, { reference: null, rollbackTarget: null }), null);
  for (const item of [1, 2, 5]) {
    assert.equal(no(item, prod), null);
    assert.match(no(item, prod, { reference: "  " }), /proof from the Preview site/, "item " + item);
  }
  for (const item of [3, 4, 6]) assert.equal(state(item, prod).needsReference, false);
  assert.match(no(5, {}, { rollbackTarget: null }), /deployment/);
  assert.equal(state(5, {}).needsReference, false);
});

test("the page shows a red warning for each switch that's on without all sign-offs, and only then", () => {
  const view = (over) => ({ environment: "production", production: true, unsigned: [4], onWithoutSignoff: [], items: [], ...over });
  const page = (gateView) => {
    const next = { "next/router": { useRouter: () => ({ query: {}, pathname: "/", asPath: "/", events: { on() {}, off() {} } }) }, "next-auth/react": { useSession: () => ({ data: null }), signOut() {} }, "next/head": { __esModule: true, default: () => null }, "@/lib/market/admin-page": {}, "@/components/layout/AdminLayout": {} };
    const ui = loadServer("src/components/admin/market/ui.tsx", next);
    const Page = loadServer("src/pages/admin/market/launch-gate/index.tsx", { ...next, "@/components/admin/market/ui": { ...ui, MarketFlagBanner: () => null, useApi: () => ({ state: { status: "ready", data: gateView }, reload() {}, refreshing: false }) } }).default;
    return renderToStaticMarkup(React.createElement(Page, { market: {}, isSuper: true }));
  };
  assert.doesNotMatch(page(view()), /gate-switch-on/);
  const html = page(view({ onWithoutSignoff: ["market.checkoutEnabled", "market.headerLink"] }));
  assert.match(html, /role="alert"[^>]*data-testid="gate-switch-on"[^>]*bg-red-50/);
  assert.match(html, /<li>Checkout<\/li><li>Header link<\/li>/);
  assert.match(html, /href="\/admin\/market#flags-title"/);
});

// ---- The site header, the public settings and the sitemap ----

function header(marketLink) {
  const router = { pathname: "/", asPath: "/", events: { on() {}, off() {} } };
  const Header = loadServer("src/components/layout/SiteHeader.tsx", {
    "next/router": { useRouter: () => router }, "next-auth/react": { useSession: () => ({ data: null }), signOut() {} },
    "@/components/cart/CartLink": { CartLink: () => null }, ...(marketLink === undefined ? {} : { "@/hooks/useSiteSettings": { useMarketLink: () => marketLink, fetchSiteSettings: async () => null } }),
  });
  return renderToStaticMarkup(React.createElement(Header.SiteHeader ?? Header.default));
}

test("the header has no Fixer Market link unless the server says so", () => {
  assert.doesNotMatch(header(undefined), /Fixer Market|href="\/market"/);
  assert.doesNotMatch(header(false), /Fixer Market|href="\/market"/);
  assert.match(header(true), /href="\/market"[^>]*>Fixer Market/);
  // The menu on small screens uses the same list.
  const source = fs.readFileSync(new URL("../../src/components/layout/SiteHeader.tsx", import.meta.url), "utf8");
  assert.equal(source.split("{navLinks.map(").length - 1, 2);
  assert.doesNotMatch(source, /\{NAV_LINKS\.map\(/);
});

/** The real flags, over made-up Setting rows, as if on this site. */
async function onSite({ rows, env, unlock }, work) {
  const saved = [process.env.VERCEL_ENV, process.env.FNO_MARKET_PROD_UNLOCK];
  const put = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  put("VERCEL_ENV", env); put("FNO_MARKET_PROD_UNLOCK", unlock);
  const asked = [];
  const list = (name, out) => ({ findMany: async (a) => { asked.push([name, a]); return out; } });
  const at = { updatedAt: NOW };
  const db = {
    setting: { findMany: async () => rows.map((key) => ({ key, value: "1" })), findUnique: async () => null },
    marketCategory: list("categories", [{ slug: "tools", ...at }]), marketListing: list("listings", [{ slug: "saw", ...at }]), seller: list("sellers", [{ slug: "fence-co", ...at }]),
    marketDocument: { findFirst: async () => null },
  };
  try { return await work(db, asked); } finally { put("VERCEL_ENV", saved[0]); put("FNO_MARKET_PROD_UNLOCK", saved[1]); }
}
const LINK_CASES = [
  [{ rows: [], env: "production", unlock: "1" }, false],
  [{ rows: ["market.enabled"], env: "production", unlock: "1" }, false],
  [{ rows: ["market.headerLink"], env: "production", unlock: "1" }, false],
  [{ rows: ["market.enabled", "market.headerLink"], env: "production" }, false],
  [{ rows: ["market.enabled", "market.headerLink"], env: "production", unlock: "1" }, true],
];

test("the public settings, the sitemap and the robots tag all follow the same switch", async () => {
  for (const [site, shown] of LINK_CASES) await onSite(site, async (db, asked) => {
    const res = { setHeader(k, v) { this[k] = v; }, status() { return this; }, json(b) { this.body = b; return this; } };
    await loadServer("src/pages/api/public/site-settings.ts", { "@/lib/db": { db } }).default({ method: "GET" }, res);
    assert.deepEqual(res.body, { logoUrl: null, marketLink: shown });

    const paths = (await loadServer("src/lib/market/sitemap.ts", { "@/lib/db": { db } }).marketSitemapPaths()).map((p) => p.path);
    assert.deepEqual(paths, shown ? ["/market", "/market/c/tools", "/market/l/saw", "/market/s/fence-co"] : []);
    if (shown) {
      assert.deepEqual(asked.find(([n]) => n === "sellers")[1].where, { status: "ACTIVE", isTest: false });
      const listings = JSON.stringify(asked.find(([n]) => n === "listings")[1].where);
      assert.match(listings, /"APPROVED"/);
      assert.match(listings, /"isTest":false/);
    } else assert.deepEqual(asked, []);

    const { pageMeta } = loadServer("src/lib/market/storefront.ts", { "@/lib/db": { db } });
    assert.equal((await pageMeta(res, false)).robots, shown ? "index,follow" : "noindex,nofollow");
  });
});

test("the nightly job is scheduled, and it fails when a check couldn't finish", async () => {
  const crons = JSON.parse(fs.readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons;
  assert.equal(crons.filter((c) => c.path === "/api/cron?job=market-reconcile").length, 1);
  const source = fs.readFileSync(new URL("../../src/pages/api/cron.ts", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("async function runMarketReconcile"), source.indexOf("async function runMarketCredentials"));
  const [first] = body.split("\n}\n");
  const js = first.replace(/: Promise<\{ message: string \}>/, "") + "\n}";
  const job = (r) => new Function("reconcileYesterday", js + "; return runMarketReconcile;")(async () => r)();
  assert.deepEqual(await job({ state: "matched", problems: 0 }), { message: "Ledger check: matched" });
  assert.deepEqual(await job({ state: "differences", problems: 2 }), { message: "Ledger check: differences (2)" });
  await assert.rejects(job({ state: "incomplete", problems: 0 }), /incomplete/);
  assert.match(source, /"market-reconcile": runMarketReconcile,/);
});

// ---- The runbook ----

test("every page and button the runbook names is really there", () => {
  const root = new URL("../../", import.meta.url);
  const read = (dir) => fs.readdirSync(new URL(dir, root), { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => fs.readFileSync(new URL(dir + "/" + f, root), "utf8")).join("\n");
  const screens = [read("src/pages/admin/market"), read("src/components/admin/market"), read("src/lib/market")].join("\n").replaceAll("&apos;", "'").replaceAll("&quot;", '"');
  const text = fs.readFileSync(new URL("docs/market/RUNBOOK.md", root), "utf8");
  // Bold that isn't something on a screen.
  const prose = ["How to read this", "Who:", "Ledger:", "Stripe refused it.", "The bank sent it back later.", "the whole order", "When it opens", "Ledger when the bank takes the money:", "If we win.", "If we lose.", "If a loss turns into a win later.", "Never roll back a marketplace migration."];
  const named = [...new Set([...text.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]))].filter((n) => !prose.includes(n));
  assert.ok(named.length > 60);
  assert.deepEqual(named.filter((n) => !screens.includes(n)), []);
  const pages = [...new Set([...text.matchAll(/`(\/admin\/[^`]+)`/g)].map((m) => m[1]))];
  assert.deepEqual(pages.filter((p) => ![".tsx", "/index.tsx"].some((end) => fs.existsSync(new URL("src/pages" + p + end, root)))), []);
  assert.doesNotMatch(text, /escrow|\u2014|\u2013/i);
});
