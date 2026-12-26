// When a booking can be canceled, finished or paid, and what people are told (SP-M4c). No database.
import test from "node:test";
import assert from "node:assert/strict";
import { loadServer } from "./_market-load.mjs";

const core = loadServer("src/lib/market/booking-lifecycle-core.ts", {});
const notice = loadServer("src/lib/market/booking-notice.ts", {});
const booking = loadServer("src/lib/market/booking-core.ts", {});
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const START = new Date("2027-03-14T15:00:00.000Z");
const at = (ms) => new Date(START.getTime() + ms);

test("exactly the agreed hours before is free, a millisecond later isn't, and nothing is free once it starts", () => {
  const b = { startAt: START, cancelFreeHours: 48 };
  assert.deepEqual([-49 * HOUR, -48 * HOUR, -48 * HOUR + 1, -47 * HOUR - 59 * MIN, -1, 0, 1].map((ms) => core.cancelTerms(b, at(ms))), ["free", "free", "late", "late", "late", "started", "started"]);
  assert.deepEqual([-1, 0].map((ms) => core.cancelTerms({ ...b, cancelFreeHours: 0 }, at(ms))), ["free", "started"]);
  assert.equal(core.cancelFreeUntil(b).getTime(), at(-48 * HOUR).getTime());
  // The clocks change on this day in the US. Hours are hours.
  assert.equal(core.cancelTerms(b, new Date("2027-03-12T15:00:00.000Z")), "free");
});

test("the hours come from the saved terms, zero included, and from the booking when they aren't there", () => {
  assert.equal(core.agreedCancelHours({ booking: { cancelFreeHours: 24 } }, 48), 24);
  assert.equal(core.agreedCancelHours({ booking: { cancelFreeHours: 0 } }, 48), 0);
  for (const bad of [null, {}, { booking: {} }, { booking: { cancelFreeHours: "24" } }, { booking: { cancelFreeHours: -1 } }, { booking: { cancelFreeHours: 1.5 } }]) assert.equal(core.agreedCancelHours(bad, 48), 48);
});

test("a balance page lasts a day at most, never past the due time, and isn't opened when Stripe's half hour won't fit", () => {
  const ends = (ms) => core.balancePageEnds(START, at(ms));
  const now = START.getTime() / 1000;
  assert.equal(ends(7 * DAY), now + 86_400 - 60);
  assert.equal(ends(2 * HOUR), now + 7200);
  assert.equal(ends(31 * MIN), now + 1860);
  assert.deepEqual([ends(31 * MIN - 1), ends(30 * MIN), ends(0), ends(-DAY)], [null, null, null, null]);
  for (let ms = 31 * MIN; ms < 3 * DAY; ms += 7 * MIN + 333) assert.ok(ends(ms) * 1000 <= at(ms).getTime());
});

test("the buttons follow the status and the clock, and go while money is unclear", () => {
  const b = { status: "CONFIRMED", startAt: START, cancelFreeHours: 48, balanceDueAt: null, confirmedByBuyerAt: null, blocked: false };
  assert.deepEqual(core.sellerActions(b, START), { complete: false, noShow: false, cancel: true });
  assert.deepEqual(core.sellerActions(b, at(1)), { complete: true, noShow: true, cancel: true });
  assert.deepEqual(core.buyerActions(b, at(-DAY)), { cancel: "late", pay: false, confirm: false });
  assert.deepEqual(core.buyerActions(b, at(1)), { cancel: null, pay: false, confirm: false });
  const waiting = { ...b, status: "AWAITING_BALANCE", balanceDueAt: at(7 * DAY) };
  assert.equal(core.buyerActions(waiting, at(HOUR)).pay, true);
  assert.equal(core.buyerActions(waiting, at(7 * DAY)).pay, false);
  assert.equal(core.buyerActions({ ...b, status: "COMPLETED" }, at(HOUR)).confirm, true);
  assert.equal(core.buyerActions({ ...b, status: "COMPLETED", confirmedByBuyerAt: START }, at(HOUR)).confirm, false);
  for (const x of [{ ...b, blocked: true }, { ...waiting, blocked: true }]) {
    assert.deepEqual(core.buyerActions(x, at(-DAY)), { cancel: null, pay: false, confirm: false });
    assert.deepEqual(core.sellerActions(x, at(1)), { complete: false, noShow: false, cancel: false });
  }
});

test("each event tells the right side the right thing, in plain words", () => {
  const facts = { title: "Boiler check", shop: "Heat Co", when: "Monday at 10", due: "Friday at 5", depositCents: 2500, balanceCents: 7500, balancePaidCents: 7950, refundCents: 2650, sellerPaysCardFee: true };
  for (const event of notice.BOOKING_EVENTS) for (const side of ["BUYER", "SELLER"]) {
    const n = notice.bookingNotice(event, side, facts);
    if (["BUYER_CONFIRMED", "OUTCOME_NEEDED"].includes(event) && side === "BUYER") { assert.equal(n, null); continue; }
    const words = n.title + " " + n.lines.join(" ");
    assert.doesNotMatch(words, /escrow|\u2014|undefined|null|NaN/i, event);
    assert.ok(words.includes("Boiler check"), event);
    assert.ok(notice.noticeKind(event, side).length <= 60);
    assert.deepEqual(notice.readNoticeKind(notice.noticeKind(event, side)), { event, side });
  }
  assert.match(notice.bookingNotice("CANCELED_IN_TIME", "BUYER", facts).lines[0], /\$26\.50/);
  assert.match(notice.bookingNotice("CANCELED_IN_TIME", "SELLER", facts).lines[0], /card fee/);
  assert.doesNotMatch(notice.bookingNotice("CANCELED_IN_TIME", "SELLER", { ...facts, sellerPaysCardFee: false }).lines[0], /card fee/);
  assert.equal(notice.readNoticeKind("BUYER_PAID"), null);
});

test("the deposit's part and the balance's part add up to the whole sale, for every split", () => {
  const line = (over) => ({ id: "l", quantity: 1, discountCents: 0, taxCents: 0, processingFeeCents: 0, commissionCents: 0, ...over });
  for (const price of [51, 9999, 10_001]) for (const deposit of [50, Math.floor(price / 3), price - 1]) for (const fee of [0, 7, 1500]) {
    if (deposit < 1 || fee > price) continue;
    const sub = { itemsCents: price, platformFeeCents: fee, fixedFeeCents: 0, lines: [line({ grossCents: price, unitPriceCents: price, platformFeeCents: fee, fixedFeeShareCents: 0 })] };
    const [a, b] = [booking.paidPart(sub, 0, deposit), booking.paidPart(sub, deposit, price - deposit)];
    assert.equal(a.itemsCents + b.itemsCents, price);
    assert.equal(a.platformFeeCents + b.platformFeeCents, fee);
    assert.equal(a.lines[0].platformFeeCents + b.lines[0].platformFeeCents, fee);
  }
});
