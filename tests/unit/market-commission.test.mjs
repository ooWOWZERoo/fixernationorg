import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { evaluateCommission, selfDealingReason, rateToBps, centsToDecimal } = await loadTs("src/lib/market/commission-guard.ts");
const { loadCommissionContext } = await loadTs("src/lib/market/commission.ts");
const { pickRule } = await loadTs("src/lib/commission-rules.ts");

const base = {
  affiliateUserId: "aff",
  affiliateStripeConnectId: "acct_Aff",
  buyerUserId: "buyer",
  seller: { ownerUserId: "owner", memberUserIds: ["owner", "staff"], stripeAccountId: "acct_Seller" },
  rule: { type: "PERCENTAGE", rateBps: 500 },
  feeCents: 750,
  listCents: 5000,
  terms: { commissionCapBps: null },
};
const run = (over) => evaluateCommission({ ...base, ...over });
const blocked = (blockedReason) => ({ allowed: false, commissionCents: 0, blockedReason });

test("an unrelated affiliate earns the full rate", () => {
  assert.deepEqual(run({}), { allowed: true, commissionCents: 250, blockedReason: null });
  assert.equal(run({ affiliateStripeConnectId: null, buyerUserId: null }).allowed, true);
});

test("every block reason", () => {
  assert.deepEqual(run({ affiliateUserId: "owner" }), blocked("SELLER_OWNER"));
  assert.deepEqual(run({ affiliateUserId: "staff" }), blocked("SELLER_MEMBER"));
  assert.deepEqual(run({ affiliateStripeConnectId: "acct_Seller" }), blocked("SHARED_PAYOUT_ACCOUNT"));
  assert.deepEqual(run({ affiliateStripeConnectId: " ACCT_SELLER " }), blocked("SHARED_PAYOUT_ACCOUNT"));
  assert.deepEqual(run({ buyerUserId: "aff" }), blocked("SELF_REFERRAL"));
  assert.deepEqual(run({ rule: null }), blocked("NO_RULE"));
  assert.deepEqual(run({ rule: { type: "FLAT", rateBps: 0 } }), blocked("RULE_NOT_PERCENTAGE"));
});

test("the owner is blocked even without a team row, and self-dealing is named before a missing rule", () => {
  assert.deepEqual(run({ affiliateUserId: "owner", seller: { ...base.seller, memberUserIds: [] } }), blocked("SELLER_OWNER"));
  assert.deepEqual(run({ affiliateUserId: "staff", rule: null }), blocked("SELLER_MEMBER"));
});

test("two missing payout accounts are not a shared one", () => {
  for (const [a, b] of [[null, null], ["", ""], [" ", null], ["", "acct_x"]]) {
    assert.equal(run({ affiliateStripeConnectId: a, seller: { ...base.seller, stripeAccountId: b } }).allowed, true);
  }
});

test("a seller's code still earns on another seller's items", () => {
  const other = { ownerUserId: "someone", memberUserIds: ["someone"], stripeAccountId: "acct_Other" };
  assert.equal(run({ affiliateUserId: "owner", affiliateStripeConnectId: "acct_Seller", seller: other }).commissionCents, 250);
});

test("commission is capped at the fee and at the terms cap on list price, and rounds down", () => {
  assert.equal(run({ rule: { type: "PERCENTAGE", rateBps: 2000 } }).commissionCents, 750);
  assert.equal(run({ terms: { commissionCapBps: 300 } }).commissionCents, 150);
  assert.equal(run({ terms: { commissionCapBps: 0 } }).commissionCents, 0);
  assert.equal(run({ terms: { commissionCapBps: 9000 } }).commissionCents, 250);
  assert.equal(run({ feeCents: 0 }).commissionCents, 0);
  assert.equal(run({ listCents: 1999 }).commissionCents, 99);
  assert.equal(run({ listCents: 199, terms: { commissionCapBps: 300 } }).commissionCents, 5);
  assert.equal(run({ listCents: 100_000_000, feeCents: 100_000_000, rule: { type: "PERCENTAGE", rateBps: 9999 } }).commissionCents, 99_990_000);
});

test("bad amounts throw instead of paying out", () => {
  for (const over of [{ listCents: 1.5 }, { listCents: -1 }, { feeCents: NaN }, { rule: { type: "PERCENTAGE", rateBps: 10_001 } }, { terms: { commissionCapBps: 0.5 } }]) assert.throws(() => run(over), RangeError);
});

test("selfDealingReason ignores rules and buyers", () => {
  assert.equal(selfDealingReason(base, base.seller), null);
  assert.equal(selfDealingReason({ ...base, affiliateUserId: "staff" }, base.seller), "SELLER_MEMBER");
});

test("stored fractions become basis points exactly", () => {
  // Every value the four-decimal column can hold up to 100%.
  for (let bps = 0; bps <= 10_000; bps++) {
    const text = Math.floor(bps / 10_000) + "." + String(bps % 10_000).padStart(4, "0");
    assert.equal(rateToBps(text), bps);
    assert.equal(rateToBps(text.replace(/\.?0+$/, "") || "0"), bps, text);
  }
  assert.equal(rateToBps("0.05"), 500);
  assert.equal(rateToBps("0.07"), 700);
  assert.equal(rateToBps("0.00005"), 1);
  assert.equal(rateToBps("0.000049"), 0);
  for (const bad of ["1.0001", "5", "-0.05", "", "abc", "1e-3", "NaN"]) assert.equal(rateToBps(bad), null, bad);
});

test("cents become exact decimal text", () => {
  for (const [cents, text] of [[0, "0.00"], [5, "0.05"], [250, "2.50"], [-1999, "-19.99"], [100_000_000, "1000000.00"]]) assert.equal(centsToDecimal(cents), text);
  assert.throws(() => centsToDecimal(1.5), RangeError);
});

const clientWith = (rules, status = "ACTIVE") => ({
  seller: { findUnique: async ({ where }) => (where.id === "s1" ? { ownerUserId: "owner", stripeAccountId: null, members: [{ userId: "owner" }] } : null) },
  affiliateAssignment: {
    findFirst: async ({ where, select }) => {
      if (where.status !== status) return null;
      const w = select.commissionRules.where;
      return { userId: "aff", stripeConnectId: null, commissionRules: rules.filter((r) => r.active === w.active && r.appliesTo === w.appliesTo) };
    },
  },
});
const rule = (over) => ({ active: true, appliesTo: "MARKET", type: "PERCENTAGE", rate: "0.05", pendingDays: 30, ...over });
const ids = { affiliateId: "a1", sellerId: "s1" };

test("only active MARKET rules price a marketplace sale", async () => {
  const load = (rules) => loadCommissionContext(clientWith(rules), ids);
  assert.equal((await load([rule({ appliesTo: null, rate: "0.5" }), rule({ appliesTo: "BOOK" }), rule({ active: false })])).rule, null);
  const best = await load([rule({ type: "FLAT", rate: "9" }), rule({}), rule({ rate: "0.0825", pendingDays: 7 }), rule({ rate: "5" })]);
  assert.deepEqual([best.rule, best.pendingDays], [{ type: "PERCENTAGE", rateBps: 825 }, 7]);
  assert.equal((await load([rule({ type: "FLAT", rate: "9" })])).rule.type, "FLAT");
});

test("an inactive affiliate has nobody to pay, and an unknown seller throws", async () => {
  assert.equal((await loadCommissionContext(clientWith([rule({})], "SUSPENDED"), ids)).affiliate, null);
  await assert.rejects(loadCommissionContext(clientWith([]), { affiliateId: "a1", sellerId: "nope" }), (e) => e.code === "seller_not_found");
});

test("membership and book sales can never pick a MARKET rule", () => {
  const market = { appliesTo: "MARKET", rate: "0.9" };
  const catchAll = { appliesTo: null, rate: "0.1" };
  const book = { appliesTo: "BOOK", rate: "0.2" };
  const schema = fs.readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
  const types = /enum ProductType \{([^}]*)\}/.exec(schema)[1].split("\n").map((l) => l.trim().split(/\s/)[0]).filter((l) => /^[A-Z_]+$/.test(l));
  assert.ok(types.includes("BOOK") && types.includes("MEMBERSHIP"));
  for (const type of [...types, null]) {
    assert.equal(pickRule([market], type), null, String(type));
    assert.equal(pickRule([market, catchAll], type), catchAll, String(type));
  }
  // Unchanged behaviour: specific beats catch-all, then the higher rate wins.
  assert.equal(pickRule([catchAll, book], "BOOK"), book);
  assert.equal(pickRule([{ appliesTo: null, rate: "0.05" }, catchAll], "BOOK"), catchAll);
});
