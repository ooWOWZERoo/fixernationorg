// The time each step of the daily money job gets (SP-M4c fixes). The clock is made up, and every step is a stand-in that only takes time.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const START = 1_000_000;
/** `takes` says how long each step runs, in ms. What each one was told comes back. */
function job(takes = {}) {
  let now = START;
  const told = [];
  const step = (name, out) => async (opts) => {
    told.push([name, opts?.budgetMs, opts?.force, opts?.by]);
    now += takes[name] ?? 0;
    return out;
  };
  const m = loadServer("src/lib/market/money-job.ts", {
    "@/lib/market/gateway": { getGateway: async () => { throw new Error("not here"); } },
    "@/lib/market/reservations": { releaseOverdueHolds: (_g, by) => step("holds", "held")({ by }) },
    "@/lib/market/booking-lifecycle": { trySweepBookings: step("bookings", "bookings") },
    "@/lib/market/booking-overdue": { tryAlertOverdueBookings: step("overdue", "overdue") },
    "@/lib/market/processing-fee": { trySettleMissingFees: (_g, opts) => step("fees", "fees")(opts) },
    "@/lib/market/payout": { runPayoutSweep: step("payouts", "sweep") },
  });
  return { m, told, clock: () => now, budgets: () => Object.fromEntries(told.map(([n, b]) => [n, b])) };
}

test("with time to spare every step gets its own maximum", async () => {
  const j = job();
  const r = await j.m.runMoneyJob({ clock: j.clock });
  assert.deepEqual(j.told.map(([n]) => n), ["holds", "bookings", "overdue", "fees", "payouts"]);
  assert.deepEqual(j.budgets(), { holds: undefined, bookings: 10_000, overdue: 5_000, fees: 8_000, payouts: 40_000 });
  assert.deepEqual(r, { held: "held", bookings: "bookings", overdue: "overdue", fees: "fees", sweep: "sweep" });
  assert.ok(j.told.every(([, , force, by]) => !force && (by === "system" || by === undefined)));
});

test("slow steps leave less for the ones after them, so the whole job stays under a minute", async () => {
  const j = job({ holds: 13_000, bookings: 15_000, overdue: 1_000, payouts: 18_000 });
  await j.m.runMoneyJob({ clock: j.clock });
  assert.deepEqual(j.budgets(), { holds: undefined, bookings: 10_000, overdue: 5_000, fees: 8_000, payouts: 52_000 - 29_000 });
  const late = job({ holds: 45_000 });
  await late.m.runMoneyJob({ clock: late.clock });
  assert.deepEqual([late.budgets().bookings, late.budgets().payouts], [7_000, 7_000]);
});

test("out of time: no step gets less than nothing", async () => {
  const j = job({ holds: 60_000 });
  await j.m.runMoneyJob({ clock: j.clock });
  assert.deepEqual(j.budgets(), { holds: undefined, bookings: 0, overdue: 0, fees: 0, payouts: 0 });
});

test("Run now has the same time, and says who pressed it", async () => {
  const j = job({ holds: 8_000, bookings: 10_000 }), by = { actor: { id: "boss" } };
  await j.m.runMoneyJob({ force: true, by, clock: j.clock });
  assert.deepEqual(j.budgets(), { holds: undefined, bookings: 10_000, overdue: 5_000, fees: 8_000, payouts: 34_000 });
  assert.deepEqual(j.told.at(-1), ["payouts", 34_000, true, by]);
  assert.equal(j.told[0][3], by);
});
