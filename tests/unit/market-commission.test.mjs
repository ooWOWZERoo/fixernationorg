import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { evaluateCommission, selfDealingReason, rateToBps, centsToDecimal } = await loadTs("src/lib/market/commission-guard.ts");
const { loadCommissionContext, changeMarketCommission } = await loadTs("src/lib/market/commission.ts");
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

// One accrued commission of 250 cents on line l1, in a fake transaction.
function commissionTx({ status = "PENDING", refunded = 0, members = [], accrued = true } = {}) {
  const line = { sellerId: "s1", affiliateId: "a1", orderId: "o1", subOrderId: "so1", lineId: "l1", simulated: true };
  const entries = accrued ? [{ ...line, journalId: "line:l1:commission", account: "COMMISSION_PAYABLE", amountCents: -250 }] : [];
  if (refunded) entries.push({ ...line, journalId: "refund:r1", account: "COMMISSION_PAYABLE", amountCents: refunded });
  const row = { id: "c1", status, sourceType: "MARKET_ORDER_LINE", sourceRef: "l1", affiliate: { userId: "aff", stripeConnectId: null } };
  const audits = [];
  const hooks = {};
  const tx = {
    $queryRaw: async () => [],
    auditLog: { create: async ({ data }) => void audits.push(data) },
    seller: {
      findUnique: async () => {
        hooks.duringCheck?.();
        return { ownerUserId: "owner", stripeAccountId: null, members: members.map((userId) => ({ userId })) };
      },
    },
    commissionLedger: {
      findUnique: async () => ({ ...row }),
      findFirst: async () => null,
      updateMany: async ({ where, data }) => (where.id === row.id && where.status.in.includes(row.status) ? (Object.assign(row, data), { count: 1 }) : { count: 0 }),
    },
    marketLedgerEntry: {
      findFirst: async ({ where }) => entries.find((e) => e.journalId === where.journalId && e.account === where.account) ?? null,
      findMany: async ({ where }) => entries.filter((e) => e.journalId === where.OR[0].journalId),
      createMany: async ({ data }) => void entries.push(...data),
      aggregate: async ({ where }) => ({ _sum: { amountCents: entries.filter((e) => e.lineId === where.lineId && e.account === where.account).reduce((n, e) => n + e.amountCents, 0) } }),
    },
  };
  const owed = () => 0 - entries.filter((e) => e.account === "COMMISSION_PAYABLE").reduce((n, e) => n + e.amountCents, 0);
  return { tx, row, entries, audits, hooks, owed };
}
const admin = { id: "admin", email: "admin@example.test" };
const changed = (e) => e.code === "commission_changed" && e.status === 409;

test("approving keeps the ledger as it is", async () => {
  for (const status of ["PENDING", "ON_HOLD"]) {
    const f = commissionTx({ status });
    assert.deepEqual(await changeMarketCommission(f.tx, "c1", "approve", { status: "APPROVED" }, admin), { ok: true });
    assert.deepEqual([f.row.status, f.owed(), f.entries.length], ["APPROVED", 250, 1]);
  }
});

test("a reversal that lands during the approval check is not overwritten", async () => {
  const f = commissionTx();
  f.hooks.duringCheck = () => (f.row.status = "REVERSED");
  await assert.rejects(changeMarketCommission(f.tx, "c1", "approve", { status: "APPROVED" }, admin), changed);
  assert.equal(f.row.status, "REVERSED");
});

test("approving a self-dealing commission reverses it and clears what is owed", async () => {
  const f = commissionTx({ members: ["aff"] });
  assert.deepEqual(await changeMarketCommission(f.tx, "c1", "approve", { status: "APPROVED" }, admin), { ok: false, reason: "SELLER_MEMBER" });
  assert.deepEqual([f.row.status, f.owed()], ["REVERSED", 0]);
});

test("a manual reversal clears what is still owed, once", async () => {
  for (const status of ["PENDING", "ON_HOLD", "APPROVED"]) {
    for (const refunded of [0, 100, 250]) {
      const f = commissionTx({ status, refunded });
      await changeMarketCommission(f.tx, "c1", "reverse", { status: "REVERSED", reversalReason: "Mistake" }, admin);
      assert.deepEqual([f.row.status, f.row.reversalReason, f.owed()], ["REVERSED", "Mistake", 0]);
      const posted = f.entries.filter((e) => e.journalId === "line:l1:commission:reversed");
      assert.deepEqual(posted.map((e) => [e.account, e.amountCents, e.simulated]), refunded === 250 ? [] : [["COMMISSION_PAYABLE", 250 - refunded, true], ["PLATFORM_REVENUE", refunded - 250, true]]);
      const audit = f.audits.find((a) => a.action === "market.commission.reversed");
      assert.deepEqual([audit.actorId, audit.metadata.reversedCents], ["admin", 250 - refunded]);
      const count = f.entries.length;
      await assert.rejects(changeMarketCommission(f.tx, "c1", "reverse", { status: "REVERSED" }, admin), changed);
      assert.equal(f.entries.length, count);
    }
  }
});

test("hold and release can't undo a reversal", async () => {
  for (const [action, status] of [["hold", "ON_HOLD"], ["release", "PENDING"]]) {
    const f = commissionTx({ status: "REVERSED" });
    await assert.rejects(changeMarketCommission(f.tx, "c1", action, { status }, admin), changed);
    assert.equal(f.row.status, "REVERSED");
  }
  const f = commissionTx({ status: "APPROVED" });
  await changeMarketCommission(f.tx, "c1", "hold", { status: "ON_HOLD" }, admin);
  await changeMarketCommission(f.tx, "c1", "release", { status: "PENDING" }, admin);
  assert.equal(f.row.status, "PENDING");
});

test("a commission with no ledger entry can't be approved or reversed", async () => {
  for (const action of ["approve", "reverse"]) {
    const f = commissionTx({ accrued: false });
    await assert.rejects(changeMarketCommission(f.tx, "c1", action, { status: "APPROVED" }, admin), (e) => e.code === "commission_unverifiable");
    assert.equal(f.row.status, "PENDING");
  }
});

test("the commissions route sends marketplace rows through one transaction, payments too", () => {
  const route = fs.readFileSync(new URL("../../src/pages/api/admin/commissions/[id].ts", import.meta.url), "utf8");
  assert.equal(route.match(/\$transaction\(async/g).length, 1);
  // The others are only changed while their status is still the one that was checked.
  assert.doesNotMatch(route, /commissionLedger\.update\(/);
  assert.match(route, /await payMarketCommission\(tx, id, payment, actor\)\s+: await changeMarketCommission\(tx,/);
  assert.doesNotMatch(route, /market_commission_payout/);
});
