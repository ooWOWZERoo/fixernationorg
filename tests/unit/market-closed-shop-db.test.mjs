// A closed shop's last payouts, and holds that have waited too long, against a real, throwaway Postgres. See _market-db.mjs.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, api, base, by, db, deliver, holds, owed, paid, pay, payout, prepare, shop, skip, sold, stripe, superAdmin } from "./_market-money.mjs";

before(prepare);
after(disconnect);
const RULE = "market.rules.holdReviewDays";
const part = (id) => db.marketSubOrder.findUniqueOrThrow({ where: { id } });
const render = (el, props) => renderToStaticMarkup(React.createElement(el, props));
/** Through the admin page's own API, so the dates it sets are the ones the payout code reads. */
const setStatus = async (seller, status) => {
  const r = await api("admin/market/sellers/[id]/index", { as: superAdmin, method: "PATCH", id: seller.id, body: { status, ...(status === "SUSPENDED" ? { suspendedReason: "Checking complaints" } : {}) } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
};
/** The console lists the oldest 100, so the part is made the oldest first. */
const dueRow = async (sub) => {
  await db.marketSubOrder.update({ where: { id: sub }, data: { payoutEligibleAt: new Date("2000-01-01") } });
  return (await payout.loadPayoutConsole()).due.find((d) => d.id === sub);
};
/** Whether the weekly run would pick this part. The run itself pays every test file's orders, so it isn't started here. */
const picked = async (sub) => (await payout.dueParts({ now: new Date(), limit: 100_000, ready: true })).some((d) => d.id === sub);
const wait = async (sub) => (await loadServer("src/lib/market/seller-money.ts", base).loadSellerPartMoney(sub)).wait;

test("a shop that closed is still paid for what it finished, once the wait is over and holds are gone", { skip }, async () => {
  const s = stripe();
  const o = await paid(s);
  await setStatus(o.seller, "CLOSED");
  assert.equal((await pay(s, o.sub)).reason, "wrong_status", "not until it's delivered");
  await deliver(o.sub, { eligibleAt: new Date(Date.now() + DAY) });
  assert.equal((await pay(s, o.sub)).reason, "not_yet");
  await deliver(o.sub);
  await holds.placeManualHold({ subOrderId: o.sub, note: "Checking the last orders", by: by() });
  assert.equal((await pay(s, o.sub)).reason, "held", "a hold still stops a closed shop");
  assert.equal(await picked(o.sub), false);
  const [h] = await db.marketPayoutHold.findMany({ where: { subOrderId: o.sub } });
  await holds.releaseHold({ holdId: h.id, note: "All of it was fine", by: by() });

  const row = await dueRow(o.sub);
  assert.deepEqual([row.wait, row.closed], [null, true]);
  assert.equal(await wait(o.sub), "next_payout");
  const cents = await owed(o.sub);
  assert.equal(await picked(o.sub), true);
  assert.equal((await pay(s, o.sub)).state, "paid");
  assert.equal(await owed(o.sub), 0);
  assert.equal((await part(o.sub)).status, "COMPLETED");
  assert.deepEqual((await db.marketTransfer.findMany({ where: { subOrderId: o.sub } })).map((t) => [t.status, t.amountCents]), [["SENT", cents]]);
});

test("a closed shop can't be sold from, so there is nothing new to pay", { skip }, async () => {
  const s = stripe();
  const sh = await shop();
  await setStatus(sh.seller, "CLOSED");
  await assert.rejects(paid(s, { shops: [sh] }));
  assert.equal(await db.marketSubOrder.count({ where: { sellerId: sh.seller.id } }), 0);
});

test("a suspended shop isn't paid, closing it doesn't get around that, and reinstating does", { skip }, async () => {
  const s = stripe();
  const [a, b] = [await sold(s), await sold(s)];
  for (const o of [a, b]) await setStatus(o.seller, "SUSPENDED");
  assert.equal((await pay(s, a.sub)).reason, "seller_not_active");
  assert.equal(await wait(a.sub), "seller_suspended");
  await setStatus(a.seller, "CLOSED");
  assert.equal((await pay(s, a.sub)).reason, "seller_not_active");
  assert.equal(await wait(a.sub), "closed_suspended");
  const row = await dueRow(a.sub);
  assert.deepEqual([row.wait, row.closed], ["seller_not_active", true]);
  assert.deepEqual([await picked(a.sub), await picked(b.sub)], [false, false], "the weekly run leaves both");
  assert.equal(s.made("createTransfer").length, 0);
  // Suspended by mistake, put back, and closed later: that's a shop in good standing.
  await setStatus(b.seller, "ACTIVE");
  await setStatus(b.seller, "CLOSED");
  assert.equal((await pay(s, b.sub)).state, "paid");
});

test("the console marks a closed shop, and only when it can still be paid", () => {
  const { PayoutStatus } = loadServer("src/components/admin/market/HoldTables.tsx", {});
  assert.match(render(PayoutStatus, { wait: null, closed: true }), /Ready.*Closed, final payouts only/);
  assert.doesNotMatch(render(PayoutStatus, { wait: null, closed: false }), /Closed/);
  assert.doesNotMatch(render(PayoutStatus, { wait: "seller_not_active", closed: true }), /final payouts/);
  const page = fs.readFileSync(new URL("../../src/pages/admin/market/payouts/index.tsx", import.meta.url), "utf8");
  assert.match(page, /<PayoutStatus wait=\{d\.wait\} closed=\{d\.closed\} \/>/);
  assert.match(page, /<OldHolds data=\{state\.data\}/);
});

test("holds past the owner's review time are listed, oldest first, and there's no list while no time is set", { skip }, async () => {
  const s = stripe();
  await db.setting.deleteMany({ where: { key: RULE } });
  const made = [];
  for (const days of [31, 45, 29]) {
    const o = await sold(s);
    await holds.placeManualHold({ subOrderId: o.sub, note: "Old hold " + days, by: by() });
    const h = await db.marketPayoutHold.findFirstOrThrow({ where: { subOrderId: o.sub } });
    await db.marketPayoutHold.update({ where: { id: h.id }, data: { placedAt: new Date(Date.now() - days * DAY) } });
    made.push(h.id);
  }
  assert.equal((await payout.loadHeldMoney()).old, null);
  const save = (value) => api("admin/market/rules", { as: superAdmin, body: { name: "holdReviewDays", value } });
  assert.equal((await save("0")).code, 400);
  const saved = await save("30");
  assert.equal(saved.code, 200, JSON.stringify(saved.body));
  try {
    const { body } = await api("admin/market/payouts/holds", { as: superAdmin, method: "GET", query: { reason: "CASE" } });
    assert.equal(body.old.days, 30);
    assert.deepEqual(body.old.holds.filter((h) => made.includes(h.id)).map((h) => h.id), [made[1], made[0]], "whatever reason is picked in the other list");
    assert.equal(body.old.count, body.old.holds.length);
    const { OldHolds } = loadServer("src/components/admin/market/HoldTables.tsx", {});
    const html = render(OldHolds, { data: body, isSuper: false, reload() {} });
    assert.match(html, new RegExp("Holds to look at again \\(" + body.old.count + "\\)"));
    assert.match(html, /more than 30 days/);
    assert.equal(render(OldHolds, { data: { ...body, old: null }, isSuper: false, reload() {} }), "");
    // It's only a list: nothing is let go.
    assert.equal(await db.marketPayoutHold.count({ where: { id: { in: made }, releasedAt: null } }), 3);
    const h = await db.marketPayoutHold.findUniqueOrThrow({ where: { id: made[1] } });
    await holds.releaseHold({ holdId: h.id, note: "Looked at it again", by: by() });
    assert.ok(!(await payout.loadHeldMoney()).old.holds.some((x) => x.id === made[1]));
  } finally { await db.setting.deleteMany({ where: { key: RULE } }); }
});
