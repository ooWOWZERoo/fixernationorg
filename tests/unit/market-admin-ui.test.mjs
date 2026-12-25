import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { isDraftLabelled } = await loadTs("src/lib/market/draft-label.ts");
const { diffLines, diffSummary, MAX_DIFF_LINES } = await loadTs("src/lib/market/text-diff.ts");
const { describeAudit } = await loadTs("src/lib/market/audit-text.ts");
const { resolveTerms, TERMS_FIELDS, TERMS_SCOPES } = await loadTs("src/lib/market/terms.ts");
const form = await loadTs("src/lib/market/terms-form.ts");
const { adminPageTitle } = await import("../../src/lib/admin-titles.ts");

test("the draft label is found in the first ten lines that have text", () => {
  assert.equal(isDraftLabelled("**DRAFT, not counsel reviewed.**\n\nBody"), true);
  assert.equal(isDraftLabelled("# DRAFT, not counsel reviewed"), true);
  assert.equal(isDraftLabelled("  draft: Not Counsel Reviewed"), true);
  assert.equal(isDraftLabelled("Terms of sale\n\nDRAFT, not counsel reviewed."), true);
  const after = (n) => Array.from({ length: n }, (_, i) => "Line " + i).join("\r\n\r\n") + "\r\n\r\nDRAFT, not counsel reviewed.";
  assert.equal(isDraftLabelled(after(9)), true);
  assert.equal(isDraftLabelled(after(10)), false);
  assert.equal(isDraftLabelled("The label reads: DRAFT, not counsel reviewed"), false);
  assert.equal(isDraftLabelled("This is not a draft."), false);
  assert.equal(isDraftLabelled(""), false);
});

test("the two real draft documents are recognised as drafts", () => {
  for (const name of ["SELLER_AGREEMENT_DRAFT.md", "BUYER_TERMS_DRAFT.md"]) {
    assert.equal(isDraftLabelled(fs.readFileSync(new URL("../../docs/market/" + name, import.meta.url), "utf8")), true, name);
  }
});

test("line diff marks added and removed lines and keeps the rest", () => {
  const lines = diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne");
  assert.deepEqual(lines.map((l) => l.type + ":" + l.text), ["same:a", "removed:b", "added:B", "same:c", "same:d", "added:e"]);
  assert.deepEqual(diffSummary(lines), { added: 2, removed: 1 });
  assert.deepEqual(diffSummary(diffLines("x\ny", "x\ny")), { added: 0, removed: 0 });
  assert.deepEqual(diffSummary(diffLines("", "one\ntwo")), { added: 2, removed: 1 });
  assert.equal(diffLines("a\n".repeat(MAX_DIFF_LINES + 1), "b"), null);
});

test("percent and dollar boxes become whole basis points and cents", () => {
  assert.equal(form.parsePercentToBps("15"), 1500);
  assert.equal(form.parsePercentToBps("15.25%"), 1525);
  assert.equal(form.parsePercentToBps("0.05"), 5);
  assert.equal(form.parsePercentToBps("100"), 10000);
  for (const bad of ["100.01", "abc", "-1", "1.234", ""]) assert.equal(form.parsePercentToBps(bad), null, bad);
  assert.equal(form.parseDollarsToCents("1.5"), 150);
  assert.equal(form.parseDollarsToCents("$1,250.07"), 125007);
  assert.equal(form.parseDollarsToCents("0"), 0);
  for (const bad of ["1.234", "abc", "-2", "1000001"]) assert.equal(form.parseDollarsToCents(bad), null, bad);
  assert.equal(form.formatBps(1500), "15%");
  assert.equal(form.formatBps(1525), "15.25%");
  assert.equal(form.formatBps(5), "0.05%");
  assert.equal(form.formatBps(1550), "15.5%");
  assert.equal(form.formatCents(125007), "$1,250.07");
});

const GLOBAL = {
  id: "g1", scope: "GLOBAL", scopeRef: null, version: 1, effectiveFrom: new Date("2027-01-01"), effectiveTo: null,
  ...Object.fromEntries(TERMS_FIELDS.map((f) => [f, null])),
  takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM", payoutDelayDays: 7,
};

test("a prefilled form round-trips to the same fields, and blank stays null (inherit)", () => {
  const f = form.formFromRow(GLOBAL);
  assert.equal(f.takeRateBps, "15");
  assert.equal(f.payoutDelayDays, "7");
  assert.equal(f.fixedFeeCents, "");
  const parsed = form.parseForm(f);
  assert.equal(parsed.ok, true);
  for (const k of TERMS_FIELDS) assert.equal(parsed.fields[k], GLOBAL[k], k);
  f.takeRateBps = "";
  assert.equal(form.parseForm(f).fields.takeRateBps, null);
  assert.equal(form.parseForm(form.emptyForm()).ok, true);
});

test("bad boxes are reported by field", () => {
  const f = form.formFromRow(GLOBAL);
  f.takeRateBps = "abc";
  f.fixedFeeCents = "1.234";
  f.processingPaidBy = "NOBODY";
  f.returnWindowDays = "99999";
  const parsed = form.parseForm(f);
  assert.equal(parsed.ok, false);
  assert.deepEqual(Object.keys(parsed.errors).sort(), ["fixedFeeCents", "processingPaidBy", "returnWindowDays", "takeRateBps"]);
});

test("changedFields marks what is set, changed and cleared", () => {
  const next = { ...GLOBAL, takeRateBps: 1200, payoutDelayDays: null, fixedFeeCents: 100 };
  const changes = form.changedFields(GLOBAL, next);
  const byKey = Object.fromEntries(changes.map((c) => [c.key, c]));
  assert.equal(byKey.takeRateBps.kind, "changed");
  assert.equal(byKey.takeRateBps.before, "15%");
  assert.equal(byKey.takeRateBps.after, "12%");
  assert.equal(byKey.payoutDelayDays.kind, "cleared");
  assert.equal(byKey.fixedFeeCents.kind, "set");
  assert.equal(changes.length, 3);
});

test("version status and current row", () => {
  const now = new Date("2027-02-01");
  const row = (v, from, to) => ({ version: v, effectiveFrom: new Date(from), effectiveTo: to ? new Date(to) : null });
  assert.equal(form.versionStatus(row(1, "2027-01-01", null), now), "in_effect");
  assert.equal(form.versionStatus(row(1, "2027-01-01", "2027-01-20"), now), "ended");
  assert.equal(form.versionStatus(row(2, "2027-03-01", null), now), "scheduled");
  assert.equal(form.versionStatus(row(3, "2027-03-01", "2027-03-01"), now), "cancelled");
  const rows = [row(1, "2027-01-01", "2027-01-20"), row(2, "2027-01-20", null), row(3, "2027-03-01", null)];
  assert.equal(form.currentRow(rows, now).version, 2);
  assert.equal(form.currentRow([row(3, "2027-03-01", null)], now).version, 3);
  assert.equal(form.currentRow([], now), null);
});

test("a standing version is shown as paused under a temporary one, then applies again", () => {
  const v1 = { version: 1, effectiveFrom: new Date("2027-01-01"), effectiveTo: null };
  const v2 = { version: 2, effectiveFrom: new Date("2027-01-15"), effectiveTo: new Date("2027-01-31") };
  const during = new Date("2027-01-20");
  assert.equal(form.versionStatus(v1, during, [v1, v2]), "paused");
  assert.equal(form.versionStatus(v2, during, [v1, v2]), "in_effect");
  assert.equal(form.currentRow([v1, v2], during).version, 2);
  assert.equal(form.versionStatus(v1, v2.effectiveTo, [v1, v2]), "in_effect");
  assert.equal(form.versionStatus(v2, v2.effectiveTo, [v1, v2]), "ended");
  assert.equal(form.versionAfter([v1], v2.effectiveTo).version, 1);
  assert.equal(form.versionAfter([], v2.effectiveTo), null);
});

test("who pays commission is fixed on the platform in a new version", () => {
  assert.equal(form.newVersionForm(null, "GLOBAL").commissionFundedBy, "PLATFORM");
  assert.equal(form.newVersionForm({ ...GLOBAL, commissionFundedBy: "SELLER" }, "SELLER").commissionFundedBy, "PLATFORM");
  assert.equal(form.newVersionForm(null, "SELLER").commissionFundedBy, "");
  assert.equal(form.newVersionForm(GLOBAL, "GLOBAL").takeRateBps, "15");
});

test("each resolved value is attributed to the row the resolver took it from", () => {
  const tier = { ...GLOBAL, id: "t1", scope: "TIER", scopeRef: "TRUSTED", ...Object.fromEntries(TERMS_FIELDS.map((f) => [f, null])), takeRateBps: 1000 };
  const seller = { ...tier, id: "s1", scope: "SELLER", scopeRef: "sel", takeRateBps: null, payoutDelayDays: 2 };
  const rows = [seller, GLOBAL, tier];
  const at = new Date("2027-02-01");
  const resolved = resolveTerms({ scopeChain: rows, at });
  const sources = form.fieldSources(rows);
  for (const k of TERMS_FIELDS) {
    if (resolved.terms[k] === null) assert.equal(sources[k], null, k);
    else assert.equal(sources[k][k], resolved.terms[k], k);
  }
  assert.equal(sources.takeRateBps.id, "t1");
  assert.equal(sources.payoutDelayDays.id, "s1");
  assert.equal(sources.processingPaidBy.id, "g1");
});

test("every scope has a choice and a label", () => {
  assert.deepEqual(Object.keys(form.SCOPE_OPTION_TEXT), [...TERMS_SCOPES]);
  assert.equal(form.scopeLabel("GLOBAL", null), "Everyone");
  assert.equal(form.scopeLabel("TIER", "TRUSTED"), "Trusted sellers");
  assert.equal(form.scopeLabel("CATEGORY", "c1", "Candles"), "Candles");
  assert.equal(form.scopeLabel("CATEGORY", "c1", null), "One category");
  assert.equal(form.scopeLabel("SELLER", "s1"), "One seller");
  assert.equal(form.scopeLabel("PRODUCT", "l1", "Beeswax candle"), "Beeswax candle");
  assert.equal(form.scopeLabel("PRODUCT", "l1"), "One listing");
});

test("audit entries read as sentences and unknown actions still show", () => {
  assert.equal(describeAudit("market.seller.suspended", { from: "ACTIVE", to: "SUSPENDED" }).title, "Seller suspended");
  assert.equal(describeAudit("market.seller.suspended", { reason: "Late orders" }).detail, "Reason: Late orders");
  assert.equal(describeAudit("market.seller.reinstated", { reason: "Late orders" }).detail, "Had been suspended for: Late orders");
  assert.equal(describeAudit("market.seller.reinstated", {}).detail, null);
  assert.equal(describeAudit("market.seller.member_added", { role: "MANAGER", userId: "x" }).detail, "Role: manager");
  assert.equal(describeAudit("market.seller.updated", { fields: ["tier"], tierFrom: "NEW", tierTo: "TOP" }).detail, "Tier went from new to top");
  assert.equal(describeAudit("market.seller.updated", { fields: ["displayName", "slug"] }).detail, "Changed: name, web address");
  assert.equal(describeAudit("market.terms.superseded", { version: 1, supersededByVersion: 2 }).detail, "Version 2 took over");
  assert.equal(describeAudit("market.something.new", null).title, "something new");
});

test("marketplace admin pages have their own tab titles", () => {
  assert.equal(adminPageTitle("/admin/market/sellers"), "Sellers — Admin");
  assert.equal(adminPageTitle("/admin/market/sellers/[id]"), "Seller details — Admin");
  assert.equal(adminPageTitle("/admin/market/documents"), "Agreements — Admin");
  assert.equal(adminPageTitle("/admin/market/terms"), "Commercial terms — Admin");
  assert.equal(adminPageTitle("/admin/market/ledger"), "Ledger — Admin");
  assert.equal(adminPageTitle("/admin/market/moderation"), "Listing review — Admin");
  assert.equal(adminPageTitle("/admin/market/categories"), "Categories — Admin");
  assert.equal(adminPageTitle("/admin/market"), "Marketplace — Admin");
});
