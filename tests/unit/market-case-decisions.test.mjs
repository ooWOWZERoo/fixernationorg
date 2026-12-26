// Deciding buyer cases (SP-M5c): the rules and the arithmetic. No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/case-decision-core.ts");
const text = await loadTs("src/lib/market/case-text.ts");
const { chargebackRefusal } = loadServer("src/lib/market/chargeback-check.ts", { "@/lib/db": { db: {} } });
const NOW = new Date("2027-01-10T12:00:00Z");
const at = (h) => new Date(NOW.getTime() + h * 3_600_000);
const make = (over = {}) => ({ status: "ESCALATED", kind: "NOT_AS_DESCRIBED", sellerDueAt: at(-1), sellerRespondedAt: null, proposedOutcome: null, returnReceivedAt: null, ...over });

test("a case can be decided once the seller has answered or run out of time, and never after it's closed", () => {
  assert.equal(core.checkDecidable(make({ status: "OPEN", sellerDueAt: at(1) }), NOW).code, "too_early");
  assert.ok(core.checkDecidable(make({ status: "OPEN", sellerDueAt: NOW }), NOW).ok);
  for (const status of ["SELLER_RESPONDED", "AWAITING_RETURN", "RETURN_IN_TRANSIT", "RETURN_RECEIVED", "ESCALATED"]) assert.ok(core.checkDecidable(make({ status }), NOW).ok, status);
  for (const status of ["RESOLVED", "WITHDRAWN"]) assert.equal(core.checkDecidable(make({ status }), NOW).code, "case_closed");
});

test("a return's refund waits for the item, unless somebody says why it shouldn't", () => {
  const back = make({ kind: "RETURN" });
  assert.equal(core.checkReturn(back, "REFUND_FULL", null).code, "return_not_received");
  assert.equal(core.checkReturn(back, "REFUND_PARTIAL", null).code, "return_not_received");
  assert.ok(core.checkReturn(back, "REFUND_FULL", "The seller moved").ok);
  assert.ok(core.checkReturn(back, "NO_REFUND", null).ok);
  assert.ok(core.checkReturn(make({ kind: "RETURN", returnReceivedAt: NOW }), "REFUND_FULL", null).ok);
  // The seller answered another kind of case by asking for the item back.
  assert.equal(core.checkReturn(make({ sellerRespondedAt: NOW }), "REFUND_FULL", null).code, "return_not_received");
  assert.ok(core.checkReturn(make({ sellerRespondedAt: NOW, proposedOutcome: "NO_REFUND" }), "REFUND_FULL", null).ok);
  assert.ok(core.checkReturn(make(), "REFUND_FULL", null).ok, "nobody asked for it back");
});

test("amounts: full is everything, partial is less, and the others take none", () => {
  assert.deepEqual(core.decidedCents("REFUND_FULL", null, 5000), { ok: true, cents: 5000 });
  assert.deepEqual(core.decidedCents("REFUND_PARTIAL", 4999, 5000), { ok: true, cents: 4999 });
  assert.deepEqual(core.decidedCents("NO_REFUND", null, 0), { ok: true, cents: 0 });
  for (const cents of [0, -1, 5000, 5001, 1.5, null]) assert.equal(core.decidedCents("REFUND_PARTIAL", cents, 5000).code, "bad_amount", String(cents));
  assert.equal(core.decidedCents("REPLACEMENT", 100, 5000).code, "bad_amount");
  assert.equal(core.decidedCents("REFUND_FULL", null, 0).code, "nothing_to_refund");
});

test("while a refund that came back is unpaid, only sending the same one again is possible", () => {
  const unpaid = { outcome: "REFUND_PARTIAL", cents: 3000 };
  for (const o of ["NO_REFUND", "REPLACEMENT"]) assert.equal(core.decidedCents(o, null, 3000, unpaid).code, "buyer_unpaid");
  assert.equal(core.decidedCents("REFUND_FULL", null, 3000, unpaid).code, "send_again_first");
  assert.equal(core.decidedCents("REFUND_PARTIAL", 2999, 3000, unpaid).code, "send_again_first");
  for (const cents of [null, 3000]) assert.deepEqual(core.decidedCents("REFUND_PARTIAL", cents, 3000, unpaid), { ok: true, cents: 3000 });
  assert.ok(core.checkUnpaid(null, { outcome: "NO_REFUND", cents: 0 }).ok);
});

test("a refund is taken from the item, then the shipping, then the seller's other items", () => {
  const a = { lineId: "b", subOrderId: "s", shippingLeftCents: 300, lines: [{ id: "a", leftCents: 700 }, { id: "b", leftCents: 500 }] };
  assert.deepEqual(core.spreadRefund(500, a), { lines: [{ lineId: "b", cents: 500 }], shipping: [] });
  assert.deepEqual(core.spreadRefund(650, a), { lines: [{ lineId: "b", cents: 500 }], shipping: [{ subOrderId: "s", cents: 150 }] });
  assert.deepEqual(core.spreadRefund(1500, a), { lines: [{ lineId: "b", cents: 500 }, { lineId: "a", cents: 700 }], shipping: [{ subOrderId: "s", cents: 300 }] });
  for (const cents of [1501, 0, -1, 1.5]) assert.equal(core.spreadRefund(cents, a), null, String(cents));
});

test("who pays: the parts add up to the cost to the cent, whatever the numbers and the policy", () => {
  let seed = 7;
  const n = (max) => (seed = (seed * 48271) % 2147483647) % (max + 1);
  for (let i = 0; i < 3000; i++) {
    const costCents = n(20_000), reserveCents = n(costCents), takeBackCents = n(costCents - reserveCents);
    const input = { costCents, reserveCents, takeBackCents, debtCents: n(25_000), nextPayoutCents: n(9_000) };
    for (const payer of core.SHORTFALL_PAYERS) {
      const p = core.whoPays({ ...input, payer });
      const parts = [p.reserveCents, p.unsentCents, p.takeBackCents, p.nextPayoutCents, p.owedCents, p.platformCents];
      assert.equal(parts.reduce((x, y) => x + y, 0), costCents, JSON.stringify([input, payer, p]));
      assert.ok(parts.every((c) => Number.isInteger(c) && c >= 0), JSON.stringify(p));
      if (payer === "seller_only") assert.equal(p.platformCents, 0);
      if (payer === "seller_then_platform") assert.ok(p.platformCents === 0 || p.nextPayoutCents === input.nextPayoutCents, "we only pay once the seller's money is used up");
    }
  }
  assert.deepEqual(core.splitShortfall(204, 100, "seller_then_platform"), { nextPayoutCents: 100, owedCents: 0, platformCents: 104 });
  assert.deepEqual(core.splitShortfall(204, 100, "seller_only"), { nextPayoutCents: 100, owedCents: 104, platformCents: 0 });
  assert.deepEqual(core.splitShortfall(204, 100, "platform"), { nextPayoutCents: 0, owedCents: 0, platformCents: 204 });
});

test("the form starts from the seller's answer and the return terms, rounded in the buyer's favor", () => {
  const s = (c, a) => core.suggestDecision(make(c), { proposedCents: null, fullCents: 999, restockingFeeBps: 0, ...a });
  assert.deepEqual(s({ proposedOutcome: "REFUND_FULL" }), { outcome: "REFUND_FULL", cents: null });
  assert.deepEqual(s({ proposedOutcome: "REFUND_PARTIAL" }, { proposedCents: 400 }), { outcome: "REFUND_PARTIAL", cents: 400 });
  assert.equal(s({ proposedOutcome: "NO_REFUND" }), null);
  assert.deepEqual(s({ kind: "RETURN" }, { restockingFeeBps: 1500 }), { outcome: "REFUND_PARTIAL", cents: 999 - 149 });
  assert.equal(s({ kind: "RETURN" }), null);
});

test("an open chargeback stops every refund, and an inquiry stops all but a full one", () => {
  assert.ok(chargebackRefusal(null, false).ok);
  assert.equal(chargebackRefusal({ inquiry: false }, true).code, "chargeback_open");
  assert.equal(chargebackRefusal({ inquiry: true }, false).code, "inquiry_open");
  assert.ok(chargebackRefusal({ inquiry: true }, true).ok);
});

test("only the newest recommendation waits for approval", () => {
  const d = (over) => ({ seq: 1, approvedAt: null, executedAt: null, failure: null, ...over });
  assert.equal(core.decisionState(d(), 1), "waiting");
  assert.equal(core.decisionState(d(), 2), "replaced");
  assert.equal(core.decisionState(d({ approvedAt: NOW }), 1), "running");
  assert.equal(core.decisionState(d({ approvedAt: NOW, failure: "x" }), 1), "failed");
  assert.equal(core.decisionState(d({ approvedAt: NOW, failure: "x", executedAt: NOW }), 1), "done");
});

test("each outcome has words for both sides, and none use a term we don't", () => {
  for (const o of core.OUTCOMES) for (const to of ["BUYER", "SELLER"]) {
    const n = text.noticeText(text.DECIDED_STEP[o], to, "Oak & Iron");
    assert.ok(n?.title && n.body.includes("Oak & Iron"), o + to);
    assert.doesNotMatch(n.title + n.body + text.decidedText(o, 100), /escrow|\u2014/i);
  }
});
