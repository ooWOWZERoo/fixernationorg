// M5b buyer cases without a database: every window to the millisecond, every move, what a case can ask for, and the words.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./_market-load.mjs";

const C = await loadTs("src/lib/market/case-core.ts");
const T = await loadTs("src/lib/market/case-text.ts");
const { buildCaseEmail } = await loadTs("src/lib/emails/market-case.ts");
const { isDraftLabelled } = await loadTs("src/lib/market/draft-label.ts");

const DAY = 86_400_000, HOUR = 3_600_000;
const T0 = new Date("2026-03-01T10:00:00.000Z");
const at = (days, ms = 0) => new Date(T0.getTime() + days * DAY + ms);
const POLICY = { sellerResponseHours: 48, returns: { windowDays: 30, shippingPayer: "seller_when_faulty", restockingFeeBps: 0 }, protection: { windowDays: 90, claimCap: "line_amount_paid" }, autoDeliveryDays: 14 };
// Paid on day 0 with 2 days of handling: delivery is estimated for day 16. It really arrived on day 5.
const goods = (over = {}) => ({ type: "GOODS_PHYSICAL", partStatus: "DELIVERED", paidAt: T0, handlingDays: 2, deliveredAt: at(5), serviceEndedAt: null, leftCents: 5000, chargebackOpen: false, caseOpen: false, ...over });
const visit = (over = {}) => goods({ type: "SERVICE", partStatus: "PAID", deliveredAt: null, handlingDays: null, serviceEndedAt: at(3), ...over });
const code = (kind, facts, now, policy = POLICY) => { const r = C.checkOpen(kind, facts, policy, now); return r.ok ? "ok" : r.code; };

test("each window opens and closes to the millisecond", () => {
  const cases = [
    ["RETURN", goods(), at(5), at(35)],
    ["NOT_AS_DESCRIBED", goods(), at(5), at(106)],
    ["NOT_RECEIVED, marked delivered early", goods(), at(5), at(106)],
    ["NOT_RECEIVED, never delivered", goods({ partStatus: "SHIPPED", deliveredAt: null }), at(16), at(106)],
    ["NOT_RECEIVED, never shipped", goods({ partStatus: "PAID", deliveredAt: null }), at(16), at(106)],
    ["NOT_RECEIVED, delivered after the estimate", goods({ deliveredAt: at(20) }), at(16), at(106)],
    ["SERVICE_PROBLEM", visit(), at(3), at(93)],
  ];
  for (const [name, facts, opens, closes] of cases) {
    const kind = name.split(",")[0];
    const near = (d, ms) => new Date(d.getTime() + ms);
    assert.equal(code(kind, facts, near(opens, -1)), "not_yet", name + " a millisecond early");
    assert.equal(code(kind, facts, opens), "ok", name + " as it opens");
    assert.equal(code(kind, facts, closes), "ok", name + " at the last moment");
    assert.equal(code(kind, facts, near(closes, 1)), "window_closed", name + " a millisecond late");
  }
});

test("a date in a refusal says it's in UTC", () => {
  assert.match(C.checkOpen("RETURN", goods(), POLICY, at(36)).message, /ended on April 5, 2026 \(UTC\)\.$/);
  assert.match(C.checkOpen("NOT_RECEIVED", goods({ partStatus: "SHIPPED", deliveredAt: null }), POLICY, at(6)).message, /by March 17, 2026 \(UTC\), you can/);
});

test("admins hear about the steps they have to act on, in words that fit where the money is", () => {
  const acts = ["ESCALATE", "TIME_OUT", "ACCEPT_REFUND", "OFFER_PARTIAL", "RETURN_RECEIVED", "RETURN_WAITING", "WITHDRAW"];
  for (const step of [...Object.keys(RULES), "RETURN_WAITING"]) for (const payout of ["held", "sent", "free"]) {
    const n = T.adminNotice(step, payout);
    assert.equal(n !== null, acts.includes(step), step);
    if (!n) continue;
    assert.equal(/on hold/.test(n.body), payout === "held", step + " " + payout);
    assert.equal(/already been paid/.test(n.body), payout === "sent", step + " " + payout);
    assert.doesNotMatch(n.title + n.body, /—|escrow/i);
  }
});

test("protection is counted from the estimated delivery date, even when the item came later", () => {
  const late = goods({ deliveredAt: at(110) });
  assert.equal(code("NOT_AS_DESCRIBED", late, at(110)), "window_closed");
  assert.equal(code("RETURN", late, at(140)), "ok");
});

test("nothing to return or complain about before delivery, and no visit means no service problem", () => {
  const f = goods({ partStatus: "SHIPPED", deliveredAt: null });
  assert.equal(code("RETURN", f, at(20)), "not_yet");
  assert.equal(code("NOT_AS_DESCRIBED", f, at(20)), "not_yet");
  assert.equal(code("SERVICE_PROBLEM", visit({ serviceEndedAt: null }), at(20)), "not_yet");
});

test("what stops a case, whatever the dates say", () => {
  const now = at(6);
  for (const [over, want] of [[{ paidAt: null }, "not_paid"], [{ partStatus: "PENDING" }, "not_paid"], [{ chargebackOpen: true }, "chargeback_open"], [{ partStatus: "CANCELED" }, "canceled"], [{ partStatus: "REFUNDED" }, "refunded"], [{ leftCents: 0 }, "refunded"], [{ caseOpen: true }, "case_open"]]) {
    for (const kind of ["RETURN", "NOT_RECEIVED", "NOT_AS_DESCRIBED"]) assert.equal(code(kind, goods(over), now), want, kind + " " + JSON.stringify(over));
    assert.equal(code("SERVICE_PROBLEM", visit(over), now), want);
  }
  assert.match(C.checkOpen("RETURN", goods({ chargebackOpen: true }), POLICY, now).message, /bank is handling it/);
  for (const kind of ["RETURN", "NOT_RECEIVED", "NOT_AS_DESCRIBED"]) assert.equal(code(kind, visit(), now), "wrong_kind");
  for (const type of ["GOODS_PHYSICAL", "GOODS_DIGITAL"]) assert.equal(code("SERVICE_PROBLEM", goods({ type }), now), "wrong_kind");
});

test("an unset policy keeps exactly the cases that need it off, and never falls back to a number", () => {
  const now = at(16);
  const all = { RETURN: goods(), NOT_RECEIVED: goods(), NOT_AS_DESCRIBED: goods(), SERVICE_PROBLEM: visit() };
  const off = (over) => Object.keys(all).filter((k) => code(k, all[k], now, { ...POLICY, ...over }) === "policy_not_configured");
  assert.deepEqual(off({}), []);
  assert.deepEqual(off({ sellerResponseHours: null }), Object.keys(all));
  assert.deepEqual(off({ returns: null }), ["RETURN"]);
  assert.deepEqual(off({ protection: null }), ["NOT_RECEIVED", "NOT_AS_DESCRIBED", "SERVICE_PROBLEM"]);
  assert.deepEqual(off({ autoDeliveryDays: null }), ["NOT_RECEIVED", "NOT_AS_DESCRIBED"]);
  assert.doesNotMatch(C.checkOpen("RETURN", goods(), { ...POLICY, returns: null }, now).message, /polic|Super Admin/i);
});

test("the snapshot holds what applied when the case was opened, and only what that kind uses", () => {
  const make = (kind, f) => { const now = at(16); const r = C.checkOpen(kind, f, POLICY, now); return C.buildSnapshot(kind, f, POLICY, r.window, now); };
  const ret = make("RETURN", goods());
  assert.deepEqual([ret.windowDays, ret.closesAt, ret.returns, ret.claimCap, ret.estimatedDeliveryAt, ret.sellerResponseHours], [30, at(35).toISOString(), { shippingPayer: "seller_when_faulty", restockingFeeBps: 0 }, null, null, 48]);
  const lost = make("NOT_RECEIVED", goods());
  assert.deepEqual([lost.windowDays, lost.closesAt, lost.returns, lost.claimCap, lost.estimatedDeliveryAt, lost.handlingDays, lost.autoDeliveryDays], [90, at(106).toISOString(), null, "line_amount_paid", at(16).toISOString(), 2, 14]);
  assert.equal(C.sellerDueAt(T0, 48).getTime() - T0.getTime(), 48 * HOUR);
});

test("a case asks for no more than its share, or than is left", () => {
  const share = (o) => C.shareCents({ paidCents: 1000, lineQuantity: 3, quantity: 1, leftCents: 1000, ...o });
  assert.deepEqual([share({}), share({ quantity: 2 }), share({ quantity: 3 }), share({ quantity: 3, leftCents: 400 })], [333, 666, 1000, 400]);
  const both = { line: 500, part: 9000 };
  assert.equal(C.mostCents("NOT_RECEIVED", "line_amount_paid", both), 500);
  assert.equal(C.mostCents("NOT_RECEIVED", "order_amount_paid", both), 9000);
  assert.equal(C.mostCents("RETURN", "order_amount_paid", both), 500);
});

const STATUSES = ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "RETURN_IN_TRANSIT", "RETURN_RECEIVED", "ESCALATED", "RESOLVED", "WITHDRAWN"];
const RULES = {
  ACCEPT_REFUND: ["SELLER", ["OPEN"], "SELLER_RESPONDED"], OFFER_PARTIAL: ["SELLER", ["OPEN"], "SELLER_RESPONDED"], OFFER_REPLACEMENT: ["SELLER", ["OPEN"], "SELLER_RESPONDED"], DECLINE: ["SELLER", ["OPEN"], "SELLER_RESPONDED"],
  APPROVE_RETURN: ["SELLER", ["OPEN"], "AWAITING_RETURN"], RETURN_RECEIVED: ["SELLER", ["RETURN_IN_TRANSIT"], "RETURN_RECEIVED"], RETURN_SENT: ["BUYER", ["AWAITING_RETURN"], "RETURN_IN_TRANSIT"],
  ESCALATE: ["BUYER", ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "RETURN_IN_TRANSIT", "RETURN_RECEIVED"], "ESCALATED"], WITHDRAW: ["BUYER", ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "ESCALATED"], "WITHDRAWN"], TIME_OUT: ["SYSTEM", ["OPEN"], "ESCALATED"],
};

test("every action, from every status, by everyone: only the listed moves work", () => {
  const now = at(10);
  for (const [action, [who, from, to]] of Object.entries(RULES)) for (const status of STATUSES) for (const by of ["BUYER", "SELLER", "SYSTEM"]) {
    const r = C.checkMove({ status, kind: "RETURN", sellerDueAt: at(1) }, action, by, now);
    const name = [action, status, by].join(" ");
    if (by === who && from.includes(status)) assert.deepEqual(r, { ok: true, to }, name);
    else assert.equal(r.code, by === who ? "wrong_status" : "wrong_side", name);
  }
  assert.ok(Object.values(RULES).every(([, , to]) => to !== "RESOLVED"), "only an admin's decision settles a case");
});

test("nobody can escalate before the seller's time is up, and a late answer still counts until then", () => {
  const c = { status: "OPEN", kind: "RETURN", sellerDueAt: at(2) };
  const go = (action, by, ms) => { const r = C.checkMove(c, action, by, at(2, ms)); return r.ok ? "ok" : r.code; };
  for (const [action, by] of [["ESCALATE", "BUYER"], ["TIME_OUT", "SYSTEM"]]) assert.deepEqual([-1, 0, 1].map((ms) => go(action, by, ms)), ["too_early", "ok", "ok"], action);
  assert.equal(C.checkMove({ ...c, sellerDueAt: null }, "ESCALATE", "BUYER", at(99)).code, "too_early");
  assert.equal(go("DECLINE", "SELLER", 1), "ok");
  assert.equal(C.checkMove({ ...c, status: "SELLER_RESPONDED" }, "ESCALATE", "BUYER", at(0)).ok, true);
});

test("only an item can be sent back", () => {
  for (const [kind, ok] of [["RETURN", true], ["NOT_AS_DESCRIBED", true], ["NOT_RECEIVED", false], ["SERVICE_PROBLEM", false]]) assert.equal(C.checkMove({ status: "OPEN", kind, sellerDueAt: at(2) }, "APPROVE_RETURN", "SELLER", at(0)).ok, ok, kind);
});

test("the finished statuses match the database's one-case-per-item index", () => {
  const sql = fs.readFileSync(new URL("../../prisma/migrations/20270116_market_m5b_cases/migration.sql", import.meta.url), "utf8");
  assert.ok(sql.includes('WHERE "status" NOT IN (' + C.FINISHED.map((s) => "'" + s + "'").join(", ") + ")"));
  assert.deepEqual(STATUSES.filter((s) => !C.canMessage(s)), [...C.FINISHED]);
});

test("each step tells the other side, and an email carries a link and no more", () => {
  const steps = { SELLER: ["OPENED", "MESSAGE", "RETURN_SENT", "ESCALATE", "TIME_OUT", "WITHDRAW"], BUYER: ["ACCEPT_REFUND", "OFFER_PARTIAL", "OFFER_REPLACEMENT", "APPROVE_RETURN", "DECLINE", "RETURN_RECEIVED", "TIME_OUT", "MESSAGE"] };
  for (const [to, list] of Object.entries(steps)) for (const step of list) {
    const notice = T.noticeText(step, to, "Oak Shop");
    assert.ok(notice, to + " " + step);
    const mail = buildCaseEmail({ notice, orderId: "o1", simulated: false, to, url: "https://x.test/case/1" });
    assert.ok(mail.text.includes("https://x.test/case/1") && mail.html.includes("https://x.test/case/1"));
    assert.doesNotMatch(mail.text + mail.html + mail.subject, /—|escrow/i);
  }
  assert.equal(T.noticeText("OPENED", "BUYER", "Oak Shop"), null);
  for (const step of ["ACCEPT_REFUND", "RETURN_RECEIVED"]) assert.match(T.noticeText(step, "BUYER", "Oak Shop").body, /No money has moved yet/);
});

test("the buyer protection draft is labelled as a draft and avoids the banned words", () => {
  const text = fs.readFileSync(new URL("../../docs/market/BUYER_PROTECTION_DRAFT.md", import.meta.url), "utf8");
  assert.equal(isDraftLabelled(text), true);
  assert.doesNotMatch(text, /—|escrow/i);
  // Every gap is a visible placeholder the owner fills in, never a leftover TODO.
  assert.doesNotMatch(text, /\bTODO\b/);
});
