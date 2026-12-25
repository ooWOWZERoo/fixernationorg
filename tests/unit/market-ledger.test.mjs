import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const { assertBalanced, assertStripeRefs, postJournalWith } = await loadTs("src/lib/market/ledger-core.ts");
const { claimDecision, claimEventWith, eventStore, STALE_AFTER_MS } = await loadTs("src/lib/market/event-log-core.ts");
const { compareLedger, unbalancedJournals } = await loadTs("src/lib/market/reconcile-core.ts");
const { createSimulatedGateway } = await loadTs("src/lib/market/gateway/simulated-core.ts");

const migration = fs.readFileSync(new URL("../../prisma/migrations/20261226_market_m1d_ledger/migration.sql", import.meta.url), "utf8");

test("the migration makes the ledger append-only in the database", () => {
  assert.match(migration, /CREATE TRIGGER "MarketLedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "MarketLedgerEntry"\s+FOR EACH ROW EXECUTE FUNCTION "market_ledger_append_only"\(\);/);
  assert.match(migration, /BEFORE TRUNCATE ON "MarketLedgerEntry"\s+FOR EACH STATEMENT EXECUTE FUNCTION "market_ledger_append_only"\(\);/);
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

// A stand-in for the table that applies the same where clauses Postgres would.
function eventTable() {
  const rows = new Map();
  const same = (a, b) => (a instanceof Date ? a.getTime() === b.getTime() : a === b);
  return {
    rows,
    stripeEventLog: {
      createMany: async ({ data: [d] }) => (rows.has(d.id) ? { count: 0 } : (rows.set(d.id, { status: "PROCESSING", error: null, processedAt: null, ...d }), { count: 1 })),
      findUnique: async ({ where }) => (rows.has(where.id) ? { ...rows.get(where.id) } : null),
      updateMany: async ({ where, data }) => {
        const row = rows.get(where.id);
        if (!row || !Object.entries(where).every(([k, v]) => same(row[k], v))) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
}
const at = (min) => new Date(Date.UTC(2026, 11, 26, 12, min));

test("event log: one winner per attempt", async () => {
  const table = eventTable();
  const store = eventStore(table);
  const claim = (min) => claimEventWith(store, "evt_1", "charge.refunded", at(min));
  assert.deepEqual(await claim(0), { state: "new", claimedAt: at(0) });
  assert.deepEqual(await claim(1), { state: "in_progress", claimedAt: null });
  const both = await Promise.all([claim(6), claim(7)]);
  assert.deepEqual(both.map((c) => c.state).sort(), ["in_progress", "retry"]);
  const winner = both.find((c) => c.state === "retry");
  assert.equal(await store.finish("evt_1", winner.claimedAt, { status: "FAILED", error: "boom" }), true);
  assert.equal(table.rows.get("evt_1").error, "boom");
  assert.deepEqual(await claim(8), { state: "retry", claimedAt: at(8) });
  assert.equal(await store.finish("evt_1", at(8), { status: "DONE", processedAt: at(9) }), true);
  assert.equal(table.rows.get("evt_1").error, null);
  assert.deepEqual(await claim(99), { state: "already_done", claimedAt: null });
});

test("event log: an attempt that was replaced can't fail or finish the newer one", async () => {
  const table = eventTable();
  const store = eventStore(table);
  const old = await claimEventWith(store, "evt_2", "charge.refunded", at(0));
  const newer = await claimEventWith(store, "evt_2", "charge.refunded", at(6));
  assert.equal(newer.state, "retry");
  assert.equal(await store.finish("evt_2", old.claimedAt, { status: "FAILED", error: "late" }), false);
  assert.equal(await store.finish("evt_2", old.claimedAt, { status: "DONE", processedAt: at(7) }), false);
  assert.deepEqual([table.rows.get("evt_2").status, table.rows.get("evt_2").error], ["PROCESSING", null]);
  assert.equal(await store.finish("evt_2", newer.claimedAt, { status: "DONE", processedAt: at(8) }), true);
  assert.equal(await store.finish("evt_2", newer.claimedAt, { status: "FAILED", error: "late" }), false);
  assert.equal(table.rows.get("evt_2").status, "DONE");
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

test("reconcile: a reversal the ledger doesn't know is missing from it, and a refund that came back is nothing", () => {
  const r = compareLedger({
    entries: [], transfers: [], ours: new Set(["re_ours", "re_bounced"]),
    transactions: [
      { id: "t1", type: "transfer_refund", netCents: 400, sourceId: "trr_1" }, { id: "t2", type: "refund", netCents: -300, sourceId: "re_ours" }, { id: "t3", type: "refund", netCents: -900, sourceId: "re_book" },
      { id: "t4", type: "refund", netCents: -200, sourceId: "re_bounced" }, { id: "t5", type: "refund_failure", netCents: 200, sourceId: "re_bounced" },
    ],
  });
  assert.deepEqual(r.variances.map((v) => [v.stripeRef, v.status, v.varianceCents]), [["trr_1", "missing_in_ledger", -400], ["re_ours", "missing_in_ledger", 300]]);
  assert.deepEqual(r.otherStripe, { count: 1, netCents: -900 });
});

test("an entry on Stripe's money needs a Stripe id unless it's simulated", () => {
  const journal = (account, stripeRef, simulated = false) => () => assertStripeRefs({ journalId: "j1", simulated, entries: [{ account, stripeRef, amountCents: 1, type: "ADJUSTMENT" }] });
  for (const account of ["PLATFORM_CASH", "PAYOUT_CLEARING", "REFUND_CLEARING"]) {
    for (const ref of [undefined, null, "", " "]) assert.throws(journal(account, ref), { code: "stripe_ref_missing" });
    assert.doesNotThrow(journal(account, "ch_1"));
    assert.doesNotThrow(journal(account, null, true));
  }
  assert.doesNotThrow(journal("EXTERNAL_PAYMENTS", null));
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
  assert.deepEqual((await gw.listTransfers({ transferGroup: "g1" })).data, [{ id: tr.id, amountCents: 500, destinationAccountId: acct.id, sourceTransactionId: null, transferGroup: "g1", metadata: {} }]);
  assert.equal((await gw.listTransfers()).data.length, 2);
});
