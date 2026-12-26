// Bank disputes (SP-M5d): the rules, the arithmetic and what goes to Stripe. No database.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadServer, loadTs } from "./_market-load.mjs";

const core = await loadTs("src/lib/market/chargeback-core.ts");
const text = await loadTs("src/lib/market/chargeback-text.ts");
const evidence = await loadTs("src/lib/market/evidence.ts");
const assertJournal = (entries) => assert.equal(entries.reduce((n, e) => n + e.amountCents, 0), 0);
const { chargebackRefusal } = loadServer("src/lib/market/chargeback-check.ts", { "@/lib/db": { db: {} } });
const { createLiveGateway } = loadServer("src/lib/market/gateway/live.ts", { "@/lib/stripe": { getStripe() { throw new Error("no real Stripe in tests"); } } });
const { createSimulatedGateway } = await loadTs("src/lib/market/gateway/simulated-core.ts");
const pay = await loadTs("src/lib/market/gateway/simulated-pay.ts");

const NOW = new Date("2027-02-01T12:00:00Z");
const at = (h) => new Date(NOW.getTime() + h * core.HOUR_MS);
const POLICY = { "disputes.lossBearer": "seller_goods_platform_fraud", "disputes.reversalTiming": "after_loss_or_accept", "disputes.sellerEvidenceHours": 72, "disputes.submitBufferHours": 48 };
const open = (over = {}) => ({ stripeStatus: "needs_response", evidenceDueAt: at(100), evidenceSubmittedAt: null, decision: null, ...over });
const KEY = "mkt-evidence-mcb_1-1";

// ---- What goes to Stripe ----

test("saving evidence always says submit: false, and only submitting says true", async () => {
  const calls = [];
  const dispute = { id: "dp_1", amount: 6000, reason: "general", status: "needs_response", is_charge_refundable: false, evidence_details: { due_by: 1, submission_count: 0 }, charge: "ch_1", payment_intent: "pi_1" };
  const gw = createLiveGateway({ disputes: { update: async (...a) => { calls.push(a); return dispute; }, close: async () => assert.fail("closed") } });
  await gw.saveDisputeEvidence({ disputeId: "dp_1", evidence: { uncategorized_text: "x" }, idempotencyKey: KEY });
  assert.deepEqual(calls[0], ["dp_1", { evidence: { uncategorized_text: "x" }, submit: false }, { idempotencyKey: KEY }]);
  await gw.submitDisputeEvidence({ disputeId: "dp_1", evidence: { uncategorized_text: "x" }, idempotencyKey: KEY });
  assert.deepEqual(calls[1], ["dp_1", { evidence: { uncategorized_text: "x" }, submit: true }, { idempotencyKey: KEY }]);
  // Nothing outside the gateway talks to Stripe about disputes.
  const files = fs.readdirSync("src", { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("gateway/live.ts"));
  for (const f of files) assert.doesNotMatch(fs.readFileSync("src/" + f, "utf8"), /disputes\.(update|close)\(/, f);
});

test("the simulator sends nothing on a save either, and knows Stripe's test words", async () => {
  const make = async (opts = {}) => {
    const map = new Map();
    const store = { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), list: async (p) => [...map].filter(([k]) => k.startsWith(p)).map(([, v]) => v) };
    map.set("market.sim.ch_sim_1", JSON.stringify({ id: "ch_sim_1", paymentIntentId: null, transferGroup: null }));
    const d = await pay.openSimulatedDispute(store, { chargeId: "ch_sim_1", seed: "a", amountCents: 6000, ...opts });
    return { store, d, gw: createSimulatedGateway(store, async () => {}) };
  };
  const said = async (words, opts) => {
    const { gw, d } = await make(opts);
    const draft = await gw.saveDisputeEvidence({ disputeId: d.id, evidence: { uncategorized_text: words }, idempotencyKey: KEY });
    assert.deepEqual([draft.submissionCount, draft.status], [0, d.status]);
    const r = await gw.submitDisputeEvidence({ disputeId: d.id, evidence: { uncategorized_text: words }, idempotencyKey: "mkt-disputesubmit-mcb_1-1" });
    if (r.status !== "needs_response") await assert.rejects(gw.submitDisputeEvidence({ disputeId: d.id, evidence: {}, idempotencyKey: "mkt-disputesubmit-mcb_1-2" }));
    return [r.status, (await gw.retrieveBalanceTransactionsForDispute(d.id)).map((t) => t.netCents).sort((a, b) => a - b)];
  };
  assert.deepEqual(await said("winning_evidence"), ["won", [-7500, 6000]]);
  assert.deepEqual(await said("losing_evidence"), ["lost", [-7500]]);
  assert.deepEqual(await said("It arrived on Monday"), ["under_review", [-7500]]);
  assert.deepEqual(await said("winning_evidence", { inquiry: true }), ["warning_closed", []]);
  assert.deepEqual(await said("escalate_inquiry_evidence", { inquiry: true }), ["needs_response", [-7500]]);
});

test("the simulator repeats its first reply for a key, like Stripe, and refuses the key for anything else", async () => {
  const map = new Map([["market.sim.ch_sim_1", JSON.stringify({ id: "ch_sim_1", paymentIntentId: null, transferGroup: null })]]);
  const store = { get: async (k) => map.get(k) ?? null, set: async (k, v) => void map.set(k, v), list: async (p) => [...map].filter(([k]) => k.startsWith(p)).map(([, v]) => v) };
  const d = await pay.openSimulatedDispute(store, { chargeId: "ch_sim_1", seed: "a", amountCents: 6000, inquiry: true });
  const gw = createSimulatedGateway(store, async () => {});
  const send = (n, words = "It arrived") => gw.submitDisputeEvidence({ disputeId: d.id, evidence: { uncategorized_text: words }, idempotencyKey: "mkt-disputesubmit-mcb_1-" + n });
  const first = await send(1);
  await pay.decideSimulatedDispute(store, d.id, "escalate");
  assert.deepEqual(await send(1), first);
  assert.equal((await gw.retrieveDispute(d.id)).status, "needs_response", "the old reply sent nothing");
  await assert.rejects(send(1, "Something else"), /already used/);
  assert.deepEqual([(await send(2)).status, (await gw.retrieveDispute(d.id)).submissionCount], ["under_review", 2]);
});

// ---- Status, deadlines and who may answer ----

test("every status Stripe has means something, and one it adds later means nothing", () => {
  assert.deepEqual(["needs_response", "warning_needs_response", "under_review", "warning_under_review", "won", "lost", "warning_closed"].map(core.stageOf), ["respond", "respond", "review", "review", "won", "lost", "dropped"]);
  for (const s of ["prevented", "constructor", "toString", ""]) assert.equal(core.stageOf(s), "unknown", s);
  assert.deepEqual(core.CLOSED_STATUSES.sort(), ["lost", "warning_closed", "won"]);
  assert.ok(core.isInquiry("warning_closed") && !core.isInquiry("needs_response"));
});

test("submitting and accepting: only while the bank waits, before the deadline and once", () => {
  for (const action of ["submit", "accept"]) {
    const ask = (over) => core.checkAnswer(action, open(over), NOW);
    assert.ok(ask({}).ok);
    assert.equal(ask({ evidenceDueAt: NOW }).code, "overdue");
    assert.ok(ask({ evidenceDueAt: at(0.001) }).ok);
    for (const stripeStatus of ["under_review", "won", "lost", "warning_closed", "prevented"]) assert.equal(ask({ stripeStatus }).code, "wrong_status", stripeStatus);
    assert.equal(ask({ evidenceSubmittedAt: NOW }).code, "already_submitted");
    assert.equal(ask({ decision: action === "submit" ? "ACCEPT" : "CHALLENGE" }).code, "already_decided");
  }
  assert.equal(core.checkAnswer("accept", open({ stripeStatus: "warning_needs_response" }), NOW).code, "inquiry");
  assert.ok(core.checkAnswer("submit", open({ stripeStatus: "warning_needs_response" }), NOW).ok);
});

test("the seller's deadline is theirs or Stripe's less our margin, whichever comes first, and nothing without both numbers", () => {
  assert.equal(core.sellerDueAt(NOW, at(336), POLICY).getTime(), at(72).getTime());
  assert.equal(core.sellerDueAt(NOW, at(100), POLICY).getTime(), at(52).getTime());
  for (const k of ["disputes.sellerEvidenceHours", "disputes.submitBufferHours"]) assert.equal(core.sellerDueAt(NOW, at(336), { ...POLICY, [k]: null }), null);
  assert.equal(core.sellerDueAt(NOW, null, POLICY), null);
});

test("alerts at the margin and at 24 hours, to the minute", () => {
  const c = (h, over = {}) => ({ ...open({ evidenceDueAt: at(h) }), bufferAlertedAt: null, dueAlertedAt: null, ...over });
  assert.deepEqual(core.alertsDue(c(48.01), 48, NOW), { buffer: false, day: false });
  assert.deepEqual(core.alertsDue(c(48), 48, NOW), { buffer: true, day: false });
  assert.deepEqual(core.alertsDue(c(24), 48, NOW), { buffer: true, day: true });
  assert.deepEqual(core.alertsDue(c(24, { bufferAlertedAt: NOW, dueAlertedAt: NOW }), 48, NOW), { buffer: false, day: false });
  assert.deepEqual(core.alertsDue(c(24), null, NOW), { buffer: false, day: true }, "the 24-hour one needs no policy");
  for (const over of [{ evidenceSubmittedAt: NOW }, { stripeStatus: "under_review" }, { evidenceDueAt: NOW }]) assert.deepEqual(core.alertsDue(c(1, over), 48, NOW), { buffer: false, day: false });
});

test("an inquiry allows a full refund only, and a dispute none", () => {
  const ask = (o, full) => { const r = chargebackRefusal(o, full); return r.ok ? "ok" : r.code; };
  assert.deepEqual([ask(null, false), ask({ inquiry: true, lost: false }, true), ask({ inquiry: true, lost: false }, false)], ["ok", "ok", "inquiry_open"]);
  for (const full of [true, false]) assert.deepEqual([ask({ inquiry: false, lost: false }, full), ask({ inquiry: false, lost: true }, full)], ["chargeback_open", "chargeback_lost"]);
});

// ---- Who pays ----

test("who carries the loss, for every policy and reason", () => {
  const bears = (lossBearer, reason) => core.sellerBears({ ...POLICY, "disputes.lossBearer": lossBearer }, reason);
  assert.deepEqual([bears("seller_goods_platform_fraud", "product_not_received"), bears("seller_goods_platform_fraud", "fraudulent")], [true, false]);
  for (const reason of ["fraudulent", "general"]) assert.deepEqual([bears("seller_all", reason), bears("platform_all", reason), bears(null, reason)], [true, false, null]);
});

test("a split never loses a cent, and never asks a seller for more than is left", () => {
  for (const [cents, weights] of [[7001, [5000, 2001]], [100, [1, 1, 1]], [1, [3, 3]], [999, [0, 10]], [500, [0, 0]]]) {
    const parts = weights.map((w, i) => ({ subOrderId: "s" + i, amountCents: w, leftCents: 100_000 }));
    for (const bears of [true, false]) {
      const shares = core.shareLoss(cents, parts, bears);
      assert.equal(shares.reduce((n, s) => n + s.amountCents, 0), cents);
      assert.ok(shares.every((s) => s.sellerShareCents === (bears ? s.amountCents : 0)));
    }
  }
  assert.deepEqual(core.shareLoss(6000, [{ subOrderId: "a", amountCents: 6000, leftCents: 4000 }], true), [{ subOrderId: "a", amountCents: 6000, sellerShareCents: 4000 }]);
  assert.equal(core.shareLoss(6000, [{ subOrderId: "a", amountCents: 6000, leftCents: -5 }], true)[0].sellerShareCents, 0);
});

test("an allocation names every seller once and adds up", () => {
  const ask = (rows) => core.checkAllocation(6000, ["a", "b"], rows.map(([subOrderId, amountCents]) => ({ subOrderId, amountCents })));
  assert.equal(ask([["a", 6000], ["b", 0]]), null);
  for (const bad of [[["a", 6000]], [["a", 3000], ["a", 3000]], [["a", 3000], ["c", 3000]], [["a", 3000], ["b", 2999]], [["a", 7000], ["b", -1000]], [["a", 3000.5], ["b", 2999.5]]]) assert.ok(ask(bad), JSON.stringify(bad));
});

test("every journal adds up to zero, says which dispute it is, and never touches sales tax", () => {
  const who = { orderId: "o", disputeId: "dp_1" };
  const parts = [{ subOrderId: "a", sellerId: "x", amountCents: 4000, sellerShareCents: 3500 }, { subOrderId: "b", sellerId: "y", amountCents: 2000, sellerShareCents: 0 }];
  const taken = core.transactionEntries(who, { amountCents: -6000, feeCents: 1500, netCents: -7500 });
  const back = core.transactionEntries(who, { amountCents: 6000, feeCents: 0, netCents: 6000 });
  const lost = core.lossEntries(who, parts);
  const late = core.lateWinEntries(who, parts);
  for (const j of [taken, back, lost, late]) {
    assertJournal(j);
    assert.ok(j.every((e) => e.stripeRef === "dp_1" && e.account !== "TAX_PAYABLE" && e.amountCents !== 0));
  }
  const sum = (rows, account) => rows.filter((e) => e.account === account).reduce((n, e) => n + e.amountCents, 0);
  assert.deepEqual([sum(taken, "PLATFORM_CASH"), sum(taken, "DISPUTE_CLEARING"), sum(taken, "DISPUTE_EXPENSE")], [-7500, 6000, 1500]);
  assert.deepEqual([sum(lost, "SELLER_PAYABLE"), sum(lost, "DISPUTE_EXPENSE"), sum(lost, "DISPUTE_CLEARING")], [3500, 2500, -6000]);
  for (const account of ["SELLER_PAYABLE", "DISPUTE_EXPENSE", "DISPUTE_CLEARING"]) assert.equal(sum([...lost, ...late], account), 0);
  assert.equal(sum([...taken, ...lost, ...late, ...back], "DISPUTE_CLEARING"), 0);
});

test("what needs a person", () => {
  const base = { sellers: 1, allocated: true, lost: false, lateWin: false, policy: POLICY, lossBooked: 0, withdrawnCents: 6000, reinstatedCents: 0, feeCents: 1500 };
  const ask = (status, over = {}) => core.attentionFor({ ...base, status, ...over });
  assert.equal(ask("needs_response"), null);
  assert.equal(ask("needs_response", { sellers: 2, allocated: false }), "allocate");
  assert.equal(ask("warning_needs_response", { sellers: 2, allocated: false }), null);
  assert.equal(ask("prevented"), "unknown_status");
  assert.equal(ask("lost", { policy: { ...POLICY, "disputes.lossBearer": null } }), "policy");
  assert.equal(ask("lost", { withdrawnCents: 0 }), "money");
  assert.equal(ask("lost", { lost: true, lossBooked: 6000 }), null);
  assert.equal(ask("lost", { lost: true, lossBooked: 5000 }), "money");
  assert.deepEqual([ask("won"), ask("won", { reinstatedCents: 6000 })], ["money", null]);
});

// ---- The evidence ----

const FACTS = {
  buyer: { name: "Ann Buyer", email: "ann@example.test" }, paidAt: at(-200), shippingAddress: { name: "Ann Buyer", address: { line1: "12 Hidden Lane", city: "Carlisle", state: "PA", postalCode: "17013" } },
  terms: { title: "Buyer terms", version: 3, acceptedAt: at(-201), ip: "1.2.3.4" },
  parts: [{ shop: "Lamps", items: [{ title: "Lamp", quantity: 2, paidCents: 5000 }], shippedAt: at(-150), carrier: "UPS", trackingNumber: "1Z999", deliveredAt: at(-100), deliveredBy: "BUYER", sellerText: "They wrote to say thanks" }],
  booking: null, cases: [{ kind: "NOT_AS_DESCRIBED", createdAt: at(-50), messages: [{ by: "BUYER", body: "The lid is cracked", at: at(-49) }] }],
};

test("the evidence is filled in from the order: terms, dates, tracking, messages and what the seller said", () => {
  const e = evidence.buildEvidence(FACTS);
  assert.deepEqual([e.customer_name, e.customer_email_address, e.customer_purchase_ip, e.shipping_carrier, e.shipping_tracking_number, e.shipping_date], ["Ann Buyer", "ann@example.test", "1.2.3.4", "UPS", "1Z999", at(-150).toISOString().slice(0, 10)]);
  assert.match(e.shipping_address, /12 Hidden Lane, Carlisle, PA, 17013/);
  assert.match(e.refund_policy_disclosure, /Buyer terms, version 3/);
  for (const x of [/buyer confirmed it arrived/, /The lid is cracked/, /They wrote to say thanks/, /tracking number 1Z999/]) assert.match(e.uncategorized_text, x);
  const bare = evidence.buildEvidence({ ...FACTS, terms: null, parts: [{ ...FACTS.parts[0], shippedAt: null, deliveredAt: null, sellerText: null }], cases: [] });
  for (const k of ["customer_purchase_ip", "shipping_address", "shipping_carrier", "refund_policy_disclosure"]) assert.ok(!(k in bare), k);
});

test("a booking says when it took place, and whether that was at the buyer's address", () => {
  const booking = { startAt: at(-90), completedAt: at(-88), confirmedByBuyerAt: at(-80), serviceAddress: { line1: "12 hidden lane.", zip: "17013-1234" }, timezone: "America/New_York" };
  const e = evidence.buildEvidence({ ...FACTS, booking });
  assert.equal(e.service_date, at(-88).toISOString().slice(0, 10));
  assert.match(e.uncategorized_text, /at the address the buyer gave/);
  assert.doesNotMatch(evidence.buildEvidence({ ...FACTS, booking: { ...booking, serviceAddress: { line1: "9 Other St", zip: "17013" } } }).uncategorized_text, /at the address the buyer gave/);
});

test("the length counts every box together, and clearing a box clears it at Stripe", () => {
  assert.equal(evidence.EVIDENCE_MAX_CHARS, 150_000);
  assert.equal(evidence.evidenceLength({ customer_name: "abc", uncategorized_text: "de" }), 5);
  assert.deepEqual(evidence.cleanEvidence({ customer_name: "  a ", shipping_carrier: "  " }), { customer_name: "a" });
  const full = evidence.fullEvidence({ customer_name: "a" });
  assert.deepEqual([Object.keys(full).length, full.customer_name, full.shipping_carrier], [evidence.FORM_FIELDS.length, "a", ""]);
});

// ---- Words ----

test("the words: buyers hear one sentence, sellers hear no names, and nobody reads an em dash", () => {
  assert.equal(text.BUYER_BANK_TEXT, "Your bank is reviewing this payment");
  const all = [text.BUYER_BANK_TEXT, ...Object.values(text.ATTENTION_TEXT), ...["ASKED", "OPENED", "WON", "LOST", "LATE_WIN"].flatMap((s) => Object.values(text.sellerChargebackNotice(s, "Lamps")))];
  for (const stripeStatus of ["needs_response", "warning_needs_response", "under_review", "won", "lost", "warning_closed", "prevented"]) {
    all.push(text.chargebackStatusText({ stripeStatus, evidenceSubmittedAt: null }).text, text.sellerChargebackStatusText({ stripeStatus, canAnswer: false }).text);
    for (const paysCents of [null, 0, 500]) all.push(text.sellerOutcomeText({ stripeStatus, paysCents, wonBack: false }, "$5.00") ?? "");
  }
  for (const t of all) assert.doesNotMatch(t, /—|[“”‘’]|escrow/i, t);
  assert.equal(text.reasonText("brand_new_reason"), "brand new reason");
  assert.equal(text.reasonText("constructor"), "constructor");
  assert.equal(text.sellerOutcomeText({ stripeStatus: "needs_response", paysCents: null, wonBack: false }, ""), null);
  assert.match(text.sellerOutcomeText({ stripeStatus: "lost", paysCents: 500, wonBack: false }, "$5.00"), /\$5\.00/);
});
