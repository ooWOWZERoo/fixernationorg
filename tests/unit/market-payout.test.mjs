// Payout arithmetic and the weekly schedule (SP-M3d-1). No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/payout-core.ts");
const MON = { every: "week", day: "MON" };
const at = (s) => new Date(s);

test("what's owed comes from SELLER_PAYABLE alone, and can go below zero", () => {
  assert.equal(core.owedCents([{ account: "SELLER_PAYABLE", amountCents: -5250 }, { account: "SELLER_PAYABLE", amountCents: 190 }, { account: "PLATFORM_CASH", amountCents: 5500 }]), 5060);
  assert.equal(core.owedCents([{ account: "SELLER_PAYABLE", amountCents: 190 }]), -190);
  assert.equal(core.payableNow({ owedCents: 5060, inFlightCents: 5000, heldBackCents: 10 }), 50);
  assert.equal(core.payableNow({ owedCents: -190, inFlightCents: 0, heldBackCents: 0 }), 0);
  assert.throws(() => core.payableNow({ owedCents: 1, inFlightCents: -1, heldBackCents: 0 }), RangeError);
});

test("debts are paid oldest first, and an offset moves money without creating any", () => {
  const debts = [{ subOrderId: "a", orderId: "oa", cents: 300 }, { subOrderId: "b", orderId: "ob", cents: 500 }];
  assert.deepEqual(core.netDebts(400, debts), { offsets: [{ ...debts[0] }, { ...debts[1], cents: 100 }], leftCents: 0 });
  assert.deepEqual(core.netDebts(1000, debts).leftCents, 200);
  assert.deepEqual(core.netDebts(0, debts), { offsets: [], leftCents: 0 });
  const entries = core.offsetEntries({ sellerId: "s", from: { orderId: "o1", subOrderId: "p1" }, to: debts[0] });
  assert.deepEqual(entries.map((e) => [e.subOrderId, e.amountCents]), [["p1", 300], ["a", -300]]);
});

test("a transfer never takes more from a charge than is left on it", () => {
  assert.deepEqual(core.splitTransfer(500, [{ paymentId: "p", leftCents: 500 }]), [{ paymentId: "p", cents: 500, usesSourceCharge: true }]);
  assert.deepEqual(core.splitTransfer(700, [{ paymentId: "p", leftCents: 500 }]), [{ paymentId: "p", cents: 500, usesSourceCharge: true }, { paymentId: "p", cents: 200, usesSourceCharge: false }]);
  assert.deepEqual(core.splitTransfer(700, [{ paymentId: "p", leftCents: -5 }]), [{ paymentId: "p", cents: 700, usesSourceCharge: false }]);
  assert.throws(() => core.splitTransfer(1, []), RangeError);
});

test("payouts are due from midnight UTC on the payout day until a run happens", () => {
  // 2027-03-01 is a Monday.
  assert.equal(core.latestPayoutDay(at("2027-03-01T00:00:00Z"), MON).toISOString(), "2027-03-01T00:00:00.000Z");
  assert.equal(core.latestPayoutDay(at("2027-02-28T23:59:59Z"), MON).toISOString(), "2027-02-22T00:00:00.000Z");
  assert.equal(core.nextPayoutDay(at("2027-03-03T10:00:00Z"), MON).toISOString(), "2027-03-08T00:00:00.000Z");
  assert.equal(core.payoutsDue(at("2027-03-02T13:00:00Z"), at("2027-03-01T13:00:00Z"), MON), false);
  assert.equal(core.payoutsDue(at("2027-03-09T13:00:00Z"), at("2027-03-01T13:00:00Z"), MON), true);
  assert.equal(core.payoutsDue(at("2027-03-01T00:00:00Z"), at("2027-02-28T23:59:59Z"), MON), true);
  assert.equal(core.payoutsDue(at("2027-03-03T13:00:00Z"), null, MON), true);
});
