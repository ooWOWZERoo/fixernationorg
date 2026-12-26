// The seller's "Fees and payouts" page against a real, throwaway Postgres: what it says has to be what an order gets. See _market-db.mjs.
import test, { after, afterEach, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";
import { DAY, base, by, db, fulfil, paid, prepare, shop, site, skip, stripe, user } from "./_market-money.mjs";

const PAGE = "src/pages/account/seller/fees.tsx";
const RULES = ["payoutCadence", "payoutDelayDays", "newSellerDelayDays", "newSellerPeriodDays", "serviceReleaseDays"].map((r) => "market.rules." + r);
let stubs, rules;
before(async () => {
  await prepare();
  if (skip) return;
  stubs = {
    ...base,
    "@/components/account/AccountNav": { AccountNav: () => null },
    "@/components/layout/SiteLayout": { SiteLayout: ({ children }) => children },
    "next/router": { useRouter: () => ({ query: {}, asPath: "/", pathname: "/" }) },
  };
  rules = await db.setting.findMany({ where: { key: { in: RULES } } });
});
afterEach(async () => {
  if (skip) return;
  await db.setting.deleteMany({ where: { OR: [{ key: { in: RULES } }, { key: { startsWith: "market.policy." } }] } });
  await db.setting.createMany({ data: rules });
});
after(disconnect);

const visit = async (as, query = {}) => {
  site.session = as && { id: as.id, email: as.email, role: "MEMBER", adminRole: null };
  const mod = loadServer(PAGE, stubs);
  const r = await mod.getServerSideProps({ req: { headers: {}, cookies: {} }, res: { setHeader() {} }, query, params: {}, resolvedUrl: "/account/seller/fees" });
  const html = r.props ? renderToStaticMarkup(React.createElement(mod.default, JSON.parse(JSON.stringify(r.props)))) : null;
  return { ...r, html, text: html?.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ") };
};
const setting = (key, value) => db.setting.upsert({ where: { key: "market." + key }, create: { key: "market." + key, value }, update: { value } });
const terms = (scope, scopeRef, data) => db.commercialTerms.create({ data: { scope, scopeRef, version: 1, effectiveFrom: new Date(Date.now() - DAY), createdBy: "test", ...data } });
const tier = (sh, data) => db.seller.update({ where: { id: sh.seller.id }, data });

test("the rate and the wait shown are the ones an order placed now gets", { skip }, async () => {
  const sh = await shop();
  await tier(sh, { tier: "NEW", activatedAt: new Date(Date.now() - 10 * DAY), timezone: "America/New_York" });
  await terms("SELLER", sh.seller.id, { takeRateBps: 1250, fixedFeeCents: 30, payoutDelayDays: 9 });
  const v = await visit(sh.owner);
  assert.equal(v.props.fees.takeRate, "12.5%");
  assert.match(v.text, /12\.5% of the item price, plus \$0\.30 for each order\. Shipping isn't counted/);
  assert.match(v.text, /You pay Stripe's card fee/);
  assert.match(v.text, /Every Monday \(UTC\)/);
  assert.match(v.text, /14 days after delivery\..*longer than the usual 9 days\. You'll get the usual wait for orders delivered from /);

  const o = await paid(stripe(), { shops: [sh] });
  const [line] = o.subs[0].lines;
  assert.equal(line.platformFeeCents, Math.round(line.grossCents * 0.125));
  await db.marketSubOrder.update({ where: { id: o.sub }, data: { status: "SHIPPED", acceptedAt: new Date(), shippedAt: new Date(), carrier: "UPS", trackingNumber: "1Z999" } });
  await fulfil.markDeliveredByAdmin({ orderId: o.orderId, subOrderId: o.sub, reason: "The buyer called", by: by() });
  const { deliveredAt, payoutEligibleAt } = await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } });
  assert.equal((payoutEligibleAt - deliveredAt) / DAY, v.props.fees.waitDays);

  // Past the new-seller period, or moved up a tier, it's the usual wait and the note is gone.
  await tier(sh, { tier: "TRUSTED" });
  const later = await visit(sh.owner);
  assert.deepEqual([later.props.fees.waitDays, later.props.fees.newSeller], [9, null]);
  assert.doesNotMatch(later.text, /new here/i);
});

test("a reserve is only shown when it would really be kept", { skip }, async () => {
  const sh = await shop();
  await tier(sh, { tier: "NEW", activatedAt: new Date() });
  const reserve = async () => (await visit(sh.owner)).props.fees.reserve;
  assert.equal(await reserve(), null);
  await terms("SELLER", sh.seller.id, { reserveBps: 2000, reserveReleaseDays: 60 });
  assert.equal(await reserve(), null, "the policy values aren't set");
  await setting("policy.reserves.releaseDays", "90");
  assert.equal(await reserve(), null, "only the time");
  await db.setting.delete({ where: { key: "market.policy.reserves.releaseDays" } });
  await setting("policy.reserves.newSellerBps", "1000");
  assert.equal(await reserve(), null, "only the rate");
  await setting("policy.reserves.releaseDays", "90");
  assert.deepEqual(await reserve(), { rate: "10%", days: 90 }, "the policy's numbers are the ones used");
  assert.match((await visit(sh.owner)).text, /keep back 10% of what you earn on each order, not counting shipping, for 90 days/);
  await tier(sh, { tier: "TRUSTED" });
  assert.equal(await reserve(), null);
});

test("what isn't set is said to be not set, with no number in its place", { skip }, async () => {
  const sh = await shop();
  await tier(sh, { tier: "NEW", activatedAt: new Date() });
  await db.setting.deleteMany({ where: { key: { in: RULES } } });
  const v = await visit(sh.owner);
  assert.deepEqual([v.props.fees.payoutDay, v.props.fees.waitDays, v.props.fees.newSeller, v.props.fees.serviceWaitDays], [null, null, null, null]);
  assert.equal(v.text.match(/We haven't set this yet\./g).length, 2);
  assert.doesNotMatch(v.text, /\d+ days?/);
  assert.doesNotMatch(v.text, /—|escrow/i);
});

test("listings with their own fee are named with it, and a seller's own rate still beats the category's", { skip }, async () => {
  const sh = await shop();
  await sh.listing(); await sh.listing();
  const [a, b] = await db.marketListing.findMany({ where: { sellerId: sh.seller.id }, orderBy: { title: "asc" } });
  await terms("CATEGORY", a.categoryId, { takeRateBps: 1000 });
  await terms("PRODUCT", b.id, { takeRateBps: 500, minFeeCents: 100, maxFeeCents: 5000 });
  const other = await shop();
  await other.listing();
  await terms("PRODUCT", (await db.marketListing.findFirstOrThrow({ where: { sellerId: other.seller.id } })).id, { takeRateBps: 700 });
  const v = await visit(sh.owner);
  assert.deepEqual(v.props.fees.otherFees, [{ fee: "10% of the item price", titles: [a.title] }, { fee: "5% of the item price, at least $1.00 and no more than $50.00", titles: [b.title] }]);
  await terms("SELLER", sh.seller.id, { takeRateBps: 1200 });
  const after_ = await visit(sh.owner);
  assert.deepEqual([after_.props.fees.takeRate, after_.props.fees.otherFees.map((o) => o.titles)], ["12%", [[b.title]]]);
});

test("a service has its own wait", { skip }, async () => {
  const sh = await shop();
  await tier(sh, { tier: "TRUSTED" });
  await sh.listing();
  assert.equal((await visit(sh.owner)).props.fees.serviceWaitDays, null);
  await db.marketListing.updateMany({ where: { sellerId: sh.seller.id }, data: { type: "SERVICE" } });
  await setting("rules.serviceReleaseDays", "5");
  assert.match((await visit(sh.owner)).text, /5 days after the job is done and paid for/);
});

test("staff on the team can read it, and nobody else can", { skip }, async () => {
  const [mine, theirs] = [await shop(), await shop()], staff = await user();
  await db.sellerMember.create({ data: { sellerId: mine.seller.id, userId: staff.id, role: "STAFF" } });
  assert.ok((await visit(staff)).html);
  assert.deepEqual((await visit(staff, { sellerId: theirs.seller.id })), { notFound: true, html: null, text: undefined });
  assert.equal((await visit(await user())).notFound, true);
  assert.match((await visit(null)).redirect.destination, /^\/signin/);
  await db.sellerMember.create({ data: { sellerId: theirs.seller.id, userId: staff.id, role: "STAFF" } });
  assert.equal((await visit(staff)).redirect.destination, "/account/seller", "with two teams, pick one first");
});

test("the page is in the route audit once", () => {
  const audit = fs.readFileSync(new URL("../../scripts/audit-v62-routes.mjs", import.meta.url), "utf8");
  assert.equal(audit.split('"/account/seller/fees"').length - 1, 1);
});
