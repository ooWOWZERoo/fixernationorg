import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { assertBalanced, postJournalWith } = await loadTs("src/lib/market/ledger-core.ts");
const { claimDecision, claimEventWith, STALE_AFTER_MS } = await loadTs("src/lib/market/event-log-core.ts");
const { compareLedger, unbalancedJournals } = await loadTs("src/lib/market/reconcile-core.ts");
const { createSimulatedGateway } = await loadTs("src/lib/market/gateway/simulated-core.ts");

const migration = fs.readFileSync(new URL("../../prisma/migrations/20261226_market_m1d_ledger/migration.sql", import.meta.url), "utf8");

test("the migration makes the ledger append-only in the database", () => {
  assert.match(migration, /CREATE TRIGGER "MarketLedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "MarketLedgerEntry"\s+FOR EACH ROW EXECUTE FUNCTION "market_ledger_append_only"\(\);/);
  assert.match(migration, /CREATE FUNCTION "market_ledger_append_only"\(\) RETURNS trigger[\s\S]*?BEGIN\s+RAISE EXCEPTION/);
  assert.match(migration, /CREATE UNIQUE INDEX "MarketLedgerEntry_idempotencyKey_key"/);
  // CommissionLedger must stay as it is.
  assert.doesNotMatch(migration, /"CommissionLedger"/);
});

function memoryLedger() {
  const rows = [];
  const audits = [];
  return {
    rows,
    audits,
    lock: async () => {},
    find: async (journalId, firstKey) => rows.filter((r) => r.journalId === journalId || r.idempotencyKey === firstKey),
    insert: async (entries) => void rows.push(...entries),
    audit: async (m) => void audits.push(m),
  };
}
const journal = (over = {}) => ({
  journalId: "order:o1:paid",
  simulated: false,
  entries: [
    { account: "PLATFORM_CASH", amountCents: 5000, type: "ORDER_PAYMENT", orderId: "o1", stripeRef: "ch_1" },
    { account: "SELLER_PAYABLE", amountCents: -4250, type: "ORDER_PAYMENT", orderId: "o1", sellerId: "s1" },
    { account: "PLATFORM_REVENUE", amountCents: -750, type: "ORDER_PAYMENT", orderId: "o1" },
  ],
  ...over,
});

test("a journal must balance in whole cents", () => {
  const amounts = (...list) => list.map((amountCents) => ({ amountCents }));
  assert.equal(assertBalanced(amounts(5000, -4250, -750)), 5000);
  assert.throws(() => assertBalanced(amounts(5000, -4999)), /off by 1 cents/);
  assert.throws(() => assertBalanced(amounts(0.5, -0.5)), /whole number/);
  assert.throws(() => assertBalanced(amounts(NaN, NaN)), /whole number/);
  assert.throws(() => assertBalanced(amounts("5", "-5")), /whole number/);
  assert.throws(() => assertBalanced(amounts(Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER)), /limit/);
  assert.throws(() => assertBalanced(amounts(5, -5, 0)), /zero/);
  assert.throws(() => assertBalanced([]), /two entries/);
});

test("posting writes every entry and one audit row, and a replay writes nothing", async () => {
  const store = memoryLedger();
  const first = await postJournalWith(store, journal());
  assert.equal(first.replayed, false);
  assert.deepEqual(store.rows.map((r) => r.idempotencyKey), ["order:o1:paid#0", "order:o1:paid#1", "order:o1:paid#2"]);
  assert.deepEqual(store.audits, [{ journalId: "order:o1:paid", entryCount: 3, debitCents: 5000, simulated: false }]);

  const again = await postJournalWith(store, journal());
  assert.equal(again.replayed, true);
  assert.equal(again.entries.length, 3);
  assert.equal(store.rows.length, 3);
  assert.equal(store.audits.length, 1);
});

test("reusing a journal id or key for something else is refused, and bad journals write nothing", async () => {
  const store = memoryLedger();
  await postJournalWith(store, journal());
  const changed = journal();
  changed.entries[1].amountCents = -4000;
  changed.entries[2].amountCents = -1000;
  await assert.rejects(postJournalWith(store, changed), (e) => e.code === "ledger_replay_mismatch");
  await assert.rejects(postJournalWith(store, journal({ simulated: true })), (e) => e.code === "ledger_replay_mismatch");
  await assert.rejects(postJournalWith(store, journal({ idempotencyKey: "another:key" })), (e) => e.code === "ledger_replay_mismatch");
  await assert.rejects(postJournalWith(store, journal({ journalId: "order:o2:paid", idempotencyKey: "order:o1:paid" })), (e) => e.code === "ledger_replay_mismatch");
  await assert.rejects(postJournalWith(store, journal({ journalId: "order:o3:paid", entries: changed.entries.slice(0, 2) })), /balance/);
  await assert.rejects(postJournalWith(store, journal({ journalId: "bad id" })), /bad journal id/);
  assert.equal(store.rows.length, 3);
});

test("event log: what each state means", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  const ago = (ms) => new Date(now.getTime() - ms);
  assert.equal(claimDecision({ status: "DONE", claimedAt: ago(1) }, now), "already_done");
  assert.equal(claimDecision({ status: "DONE", claimedAt: ago(STALE_AFTER_MS * 10) }, now), "already_done");
  assert.equal(claimDecision({ status: "FAILED", claimedAt: ago(1) }, now), "retry");
  assert.equal(claimDecision({ status: "PROCESSING", claimedAt: ago(STALE_AFTER_MS) }, now), "in_progress");
  assert.equal(claimDecision({ status: "PROCESSING", claimedAt: ago(STALE_AFTER_MS + 1) }, now), "retry");
});

test("event log: one winner per attempt", async () => {
  const rows = new Map();
  const store = {
    insert: async (id, type, now) => (rows.has(id) ? false : (rows.set(id, { type, status: "PROCESSING", claimedAt: now }), true)),
    read: async (id) => ({ ...rows.get(id) }),
    reclaim: async (id, seen, now) => {
      const row = rows.get(id);
      if (row.status !== seen.status || row.claimedAt.getTime() !== seen.claimedAt.getTime()) return false;
      Object.assign(row, { status: "PROCESSING", claimedAt: now });
      return true;
    },
  };
  const at = (min) => new Date(Date.UTC(2026, 11, 26, 12, min));
  assert.equal(await claimEventWith(store, "evt_1", "charge.refunded", at(0)), "new");
  assert.equal(await claimEventWith(store, "evt_1", "charge.refunded", at(1)), "in_progress");
  const both = await Promise.all([claimEventWith(store, "evt_1", "charge.refunded", at(6)), claimEventWith(store, "evt_1", "charge.refunded", at(6.5))]);
  assert.deepEqual(both.sort(), ["in_progress", "retry"]);
  rows.get("evt_1").status = "FAILED";
  assert.equal(await claimEventWith(store, "evt_1", "charge.refunded", at(7)), "retry");
  rows.get("evt_1").status = "DONE";
  assert.equal(await claimEventWith(store, "evt_1", "charge.refunded", at(99)), "already_done");
});

const entry = (over) => ({ journalId: "j1", account: "PLATFORM_CASH", amountCents: 0, stripeRef: null, simulated: false, ...over });

test("reconcile: a charge matches Stripe's net once its fee is posted, and a payout by its transfer", () => {
  const r = compareLedger({
    entries: [
      entry({ amountCents: 5000, stripeRef: "ch_1" }),
      entry({ journalId: "j1fee", amountCents: -175, stripeRef: "ch_1" }),
      entry({ journalId: "j1fee", account: "PROCESSING_EXPENSE", amountCents: 175, stripeRef: "ch_1" }),
      entry({ journalId: "j2", account: "PAYOUT_CLEARING", amountCents: -4250, stripeRef: "tr_1" }),
      entry({ journalId: "j2", account: "SELLER_PAYABLE", amountCents: 4250, stripeRef: "tr_1" }),
    ],
    transactions: [{ id: "txn_1", netCents: 4825, sourceId: "ch_1" }, { id: "txn_1", netCents: 4825, sourceId: "ch_1" }, { id: "txn_2", netCents: -4250, sourceId: "tr_1" }],
    transfers: [{ id: "tr_1", amountCents: 4250, transferGroup: "order_1" }],
  });
  assert.equal(r.matched, 2);
  assert.deepEqual(r.variances, []);
  assert.equal(r.totalVarianceCents, 0);
});

test("reconcile: each kind of difference is reported by journal, and differences can't cancel out", () => {
  const r = compareLedger({
    entries: [
      entry({ journalId: "a", amountCents: 1000, stripeRef: "ch_a" }),
      entry({ journalId: "b", amountCents: 500, stripeRef: "ch_b" }),
      entry({ journalId: "c", amountCents: 70, stripeRef: null }),
    ],
    transactions: [{ id: "t1", netCents: 1500, sourceId: "ch_a" }, { id: "t2", netCents: 900, sourceId: "ch_membership" }, { id: "t3", netCents: -300, sourceId: "tr_x" }],
    transfers: [{ id: "tr_x", amountCents: 300, transferGroup: "order_9" }],
  });
  assert.equal(r.matched, 0);
  assert.deepEqual(
    r.variances.map((v) => [v.status, v.journalIds.join(), v.varianceCents, v.transferGroup]),
    [["amount_differs", "a", -500, null], ["missing_in_stripe", "b", 500, null], ["missing_in_ledger", "", 300, "order_9"], ["no_stripe_ref", "c", 70, null]],
  );
  assert.equal(r.totalVarianceCents, 1370);
  assert.deepEqual(r.otherStripe, { count: 1, netCents: 900 });
});

test("reconcile: simulated entries are left out and counted", () => {
  const r = compareLedger({ entries: [entry({ amountCents: 900, stripeRef: "ch_sim_a", simulated: true }), entry({ account: "TAX_PAYABLE", amountCents: -900, simulated: true })], transactions: [], transfers: [] });
  assert.equal(r.simulatedSkipped, 2);
  assert.equal(r.matched, 0);
  assert.deepEqual(r.variances, []);
});

test("journals that don't add up are listed", () => {
  assert.deepEqual(unbalancedJournals([entry({ amountCents: 5 }), entry({ amountCents: -5 }), entry({ journalId: "x", amountCents: 3 })]), [{ journalId: "x", offByCents: 3 }]);
});

test("the simulated gateway lists transfers by group", async () => {
  const data = new Map();
  const store = { get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), list: async (p) => [...data].filter(([k]) => k.startsWith(p)).map(([, v]) => v) };
  const gw = createSimulatedGateway(store, async () => {});
  const acct = await gw.createConnectAccount({ sellerId: "s1", idempotencyKey: "mkt-account-s1" });
  await gw.createAccountLink({ accountId: acct.id, refreshUrl: "https://x.test/r", returnUrl: "https://x.test/ok", idempotencyKey: "mkt-link-s1" });
  const tr = await gw.createTransfer({ amountCents: 500, destinationAccountId: acct.id, transferGroup: "g1", idempotencyKey: "mkt-transfer-a1" });
  await gw.createTransfer({ amountCents: 700, destinationAccountId: acct.id, transferGroup: "g2", idempotencyKey: "mkt-transfer-a2" });
  await gw.createTransferReversal({ transferId: tr.id, amountCents: 100, idempotencyKey: "mkt-reversal-a1" });
  assert.deepEqual((await gw.listTransfers({ transferGroup: "g1" })).data, [{ id: tr.id, amountCents: 500, destinationAccountId: acct.id, sourceTransactionId: null, transferGroup: "g1" }]);
  assert.equal((await gw.listTransfers()).data.length, 2);
});
