// The overdue-checkout sweep against a small fake database. The same code runs
// against a real Postgres in market-checkout-db.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const NOW = new Date("2027-01-15T12:00:00Z");
const minutesAgo = (n) => new Date(NOW.getTime() - n * 60_000);

function setup({ sessionId = "cs_1", simulated = false, stockOk = true } = {}) {
  const s = { payment: "OPEN", order: "PENDING", sub: "PENDING", released: 0, audits: [], where: null };
  const tx = {
    marketPayment: {
      findMany: async ({ where }) => { s.where = where; return s.payment === "OPEN" ? [{ id: "p1", orderId: "o1", simulated, stripeCheckoutSessionId: sessionId }] : []; },
      updateMany: async ({ data }) => { if (s.payment !== "OPEN") return { count: 0 }; if (data.status) s.payment = data.status; return { count: 1 }; },
      findUniqueOrThrow: async () => ({ orderId: "o1" }),
    },
    marketOrder: { updateMany: async ({ data }) => { s.order = data.status; return { count: 1 }; } },
    marketSubOrder: { updateMany: async ({ data }) => { s.sub = data.status; } },
    marketOrderLine: { findMany: async () => [{ variantId: "v1", quantity: 2 }] },
    booking: { findFirst: async () => null },
    auditLog: { create: async ({ data }) => void s.audits.push(data) },
    $executeRaw: async () => { if (!stockOk) return 0; s.released += 1; return 1; },
  };
  const db = { ...tx, $transaction: async (fn) => { const before = structuredClone(s); try { return await fn(tx); } catch (e) { Object.assign(s, before); throw e; } } };
  const lib = loadServer("src/lib/market/reservations.ts", { "@/lib/db": { db } });
  return { s, run: (opts) => quiet(() => lib.releaseExpiredReservations({ now: NOW, ...opts })) };
}

async function quiet(fn) {
  const real = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = real; }
}

const info = (status, paymentStatus = "unpaid") => ({ id: "cs_1", status, paymentStatus });
const gateway = (over = {}) => ({ kind: "live", retrieveCheckoutSession: async () => info("open"), expireCheckoutSession: async () => info("expired"), ...over });
const load = (g) => async () => g;

test("open: the session is closed first, then the stock goes back with an audit entry", async () => {
  const t = setup();
  const calls = [];
  const report = await t.run({ loadGateway: load(gateway({ expireCheckoutSession: async (i) => { calls.push([i, t.s.released]); return info("expired"); } })) });
  assert.deepEqual(calls, [[{ sessionId: "cs_1", idempotencyKey: "mkt-expire-p1" }, 0]]);
  assert.deepEqual(report, { checked: 1, released: 1, paid: 0, left: [], more: false });
  assert.deepEqual([t.s.payment, t.s.order, t.s.sub, t.s.released], ["EXPIRED", "EXPIRED", "CANCELED", 1]);
  assert.deepEqual(t.s.audits.map((a) => [a.action, a.actorEmail]), [["market.reservation.released", "system:market"]]);
});

test("already expired at Stripe: released without closing it again", async () => {
  const t = setup();
  const report = await t.run({ loadGateway: load(gateway({ retrieveCheckoutSession: async () => info("expired"), expireCheckoutSession: async () => assert.fail("not needed") })) });
  assert.equal(report.released, 1);
});

test("paid: the hook runs, and until it works the stock stays held and it's reported", async () => {
  const paid = gateway({ retrieveCheckoutSession: async () => info("complete", "paid"), expireCheckoutSession: async () => assert.fail("never close a paid one") });
  const t = setup();
  assert.deepEqual((await t.run({ loadGateway: load(paid) })).left, [{ orderId: "o1", reason: "paid_not_finished" }]);
  assert.deepEqual([t.s.payment, t.s.order, t.s.released], ["OPEN", "PENDING", 0]);
  const seen = [];
  const ok = await t.run({ loadGateway: load(paid), onPaid: async (_g, id) => void seen.push(id) });
  assert.deepEqual([ok.paid, ok.left, seen, t.s.released], [1, [], ["cs_1"], 0]);
});

test("paid while we were closing it: the refusal is checked again and the sale is kept", async () => {
  const t = setup();
  let looks = 0;
  const g = gateway({ retrieveCheckoutSession: async () => (looks++ === 0 ? info("open") : info("complete", "paid")), expireCheckoutSession: async () => { throw new Error("not open"); } });
  assert.equal((await t.run({ loadGateway: load(g) })).left[0].reason, "paid_not_finished");
  // Before, after, and once more by the code that records the sale.
  assert.deepEqual([looks, t.s.released, t.s.payment], [3, 0, "OPEN"]);
});

test("Stripe unreachable, no gateway, the wrong mode, or an unclear answer: nothing is released", async () => {
  const down = async () => { throw new Error("down"); };
  for (const [opts, loadGateway, reason] of [
    [{}, load(gateway({ retrieveCheckoutSession: down })), "stripe_unreachable"],
    [{}, down, "stripe_unreachable"],
    [{ simulated: true }, load(gateway()), "wrong_stripe_mode"],
    [{}, load(gateway({ expireCheckoutSession: down })), "session_unclear"],
    [{ stockOk: false }, load(gateway()), "release_failed"],
  ]) {
    const t = setup(opts);
    const report = await t.run({ loadGateway });
    assert.deepEqual([report.released, report.left], [0, [{ orderId: "o1", reason }]], reason);
    assert.deepEqual([t.s.payment, t.s.order, t.s.released, t.s.audits.length], ["OPEN", "PENDING", 0, 0], reason);
  }
});

test("a payment that never got a session waits 10 more minutes, and needs no Stripe", async () => {
  const t = setup({ sessionId: null });
  const report = await t.run({ loadGateway: async () => assert.fail("no need to ask Stripe") });
  assert.equal(report.released, 1);
  assert.deepEqual(t.s.where.OR, [
    { stripeCheckoutSessionId: { not: null }, expiresAt: { lte: NOW } },
    { stripeCheckoutSessionId: null, expiresAt: { lte: minutesAgo(10) } },
  ]);
  // A second run finds nothing left to do.
  assert.equal((await t.run({ loadGateway: async () => assert.fail("idle") })).checked, 0);
});
