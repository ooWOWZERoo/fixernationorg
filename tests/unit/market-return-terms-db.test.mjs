// Return terms from the listing to the order line, the pages and a case, against a real, throwaway Postgres.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { disconnect, lib, quoteLib, start, terms, toItems } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";
import { base, db, deliver, order, paid, prepare, quiet, shop, skip, stripe, user } from "./_market-money.mjs";

const YES = { returnsAccepted: true, returnWindowDays: 10, returnShippingPaidBy: "BUYER", restockingFeeBps: 500, returnNote: "<b>Keep the box</b>" };
const DAY = 86_400_000;
const POLICY = { "cases.sellerResponseHours": "48", "returns.windowDays": "30", "returns.shippingPayer": "seller_when_faulty", "returns.restockingFeeBps": "0", "protection.windowDays": "90", "protection.claimCap": "line_amount_paid" };
let snap, cases, forms, s;

before(async () => {
  await prepare();
  if (skip) return;
  snap = await loadTs("src/lib/market/terms-snapshot.ts");
  cases = loadServer("src/lib/market/cases.ts", { ...base, "@/lib/market/flags": { ...base["@/lib/market/flags"], isMarketEnabled: async () => true } });
  forms = loadServer("src/lib/market/case-views.ts", base);
  for (const [k, value] of Object.entries(POLICY)) await db.setting.upsert({ where: { key: "market.policy." + k }, create: { key: "market.policy." + k, value }, update: { value } });
  s = stripe();
});
after(async () => { if (!skip) await db.setting.deleteMany({ where: { key: { startsWith: "market.policy." } } }); await disconnect(); });

/** A shop whose one listing has these return terms. */
async function shopWith(columns) {
  const sh = await shop();
  const { listing } = sh;
  sh.listing = async (o) => { const id = await listing(o); await db.marketListing.updateMany({ where: { variants: { some: { id } } }, data: columns }); return id; };
  return sh;
}
const line = async (sub) => db.marketOrderLine.findFirstOrThrow({ where: { subOrderId: sub } });
const open = (o, who, kind, now) => quiet(() => cases.openCase({ buyerId: who.id, by: { actor: { id: who.id, email: who.email }, ip: null }, now, input: { lineId: o.lineId, kind, quantity: 1, statement: "The lid was cracked right across" } }));

test("an order keeps the return terms it was bought under, whatever the seller changes later", { skip }, async () => {
  const who = await user();
  const sh = await shopWith(YES);
  const o = await paid(s, { shops: [sh], who });
  await deliver(o.sub);
  const l = await line(o.sub);
  assert.deepEqual(l.termsSnapshot.returns, { accepted: true, windowDays: 10, shippingPaidBy: "BUYER", restockingFeeBps: 500, note: "<b>Keep the box</b>" });
  assert.equal(l.termsHash, snap.hashTermsSnapshot(l.termsSnapshot));
  await db.marketListing.updateMany({ where: { sellerId: sh.seller.id }, data: { returnsAccepted: false, returnWindowDays: null, returnShippingPaidBy: null, restockingFeeBps: null } });

  const text = ["Returns are accepted for 10 days after delivery.", "The buyer pays for return shipping.", "The seller may ask to keep a restocking fee of 5%."];
  const { loadBuyerOrder } = loadServer("src/lib/market/order-views.ts", base);
  const { loadSellerOrder } = loadServer("src/lib/market/seller-orders.ts", base);
  const [buyerLine] = (await loadBuyerOrder(o.orderId, who.id)).parts[0].lines;
  const [sellerLine] = (await loadSellerOrder(o.sub, sh.owner.id)).lines;
  for (const x of [buyerLine, sellerLine]) {
    assert.deepEqual(x.returns.lines, text);
    assert.equal("termsSnapshot" in x, false, "the fees in the snapshot stay on the server");
  }
  const { ReturnTermsText } = loadServer("src/components/market/ReturnTerms.tsx", base);
  const html = renderToStaticMarkup(React.createElement(ReturnTermsText, { returns: buyerLine.returns }));
  assert.match(html, /&lt;b&gt;Keep the box&lt;\/b&gt;/);

  const ends = new Date(l.id && (await db.marketSubOrder.findUniqueOrThrow({ where: { id: o.sub } })).deliveredAt.getTime() + 10 * DAY);
  const late = await forms.loadCaseForm(o.orderId, who.id, new Date(ends.getTime() + 1));
  assert.match(late.lines[0].kinds.find((k) => k.kind === "RETURN").problem, /time to do this ended/);
  await assert.rejects(open({ lineId: l.id }, who, "RETURN", new Date(ends.getTime() + 1)), (e) => e.code === "window_closed");
  const { id } = await open({ lineId: l.id }, who, "RETURN", ends);
  const saved = await db.marketCase.findUniqueOrThrow({ where: { id } });
  assert.deepEqual(saved.policySnapshot.returns, { shippingPayer: "buyer_always", restockingFeeBps: 500 });
});

test("no returns: a return is refused, an item that isn't as described isn't", { skip }, async () => {
  const who = await user();
  const o = await paid(s, { shops: [await shopWith({ returnsAccepted: false })], who });
  await deliver(o.sub);
  const { id: lineId } = await line(o.sub);
  await assert.rejects(open({ lineId }, who, "RETURN"), (e) => e.code === "no_returns");
  assert.ok((await open({ lineId }, who, "NOT_AS_DESCRIBED")).id);
});

test("a listing without return terms sells and returns as it did before", { skip }, async () => {
  const who = await user();
  const o = await paid(s, { who });
  await deliver(o.sub);
  const l = await line(o.sub);
  assert.equal("returns" in l.termsSnapshot, false);
  const { id } = await open({ lineId: l.id }, who, "RETURN", new Date(Date.now() + 29 * DAY));
  assert.deepEqual((await db.marketCase.findUniqueOrThrow({ where: { id } })).policySnapshot.returns, { shippingPayer: "seller_when_faulty", restockingFeeBps: 0 });
});

test("the cart shows the terms, and nobody pays under ones they weren't shown", { skip }, async () => {
  const who = await user();
  const sh = await shopWith(YES);
  const items = toItems([[await sh.listing(), 1]]);
  const quote = async () => quoteLib.publicQuote(await quoteLib.quoteMarketCart(items, { buyerId: who.id, simulated: true, promo: null, now: new Date() }));
  const shown = await quote();
  assert.equal(shown.lines[0].returns.lines[0], "Returns are accepted for 10 days after delivery.");
  await db.marketListing.updateMany({ where: { sellerId: sh.seller.id }, data: { returnWindowDays: 5 } });
  const buy = (expectedReturnsHash) => start(who, [[items[0].variantId, 1]], s.gw, { expectedReturnsHash });
  await assert.rejects(buy(shown.returnsHash), (e) => e.code === "returns_changed");
  assert.equal(await db.marketOrder.count({ where: { buyerId: who.id } }), 0);
  const { orderId } = await buy((await quote()).returnsHash);
  assert.equal((await order(orderId)).subOrders[0].lines[0].termsSnapshot.returns.windowDays, 5);
});

test("a new goods listing can't go to review without return terms, and one that's already live can be put back", { skip }, async () => {
  const listings = loadServer("src/lib/market/seller-listings.ts", base);
  const sh = await shop();
  await sh.listing();
  const row = await db.marketListing.findFirstOrThrow({ where: { sellerId: sh.seller.id }, include: listings.LISTING_INCLUDE });
  const missing = (list) => list.some((p) => p.startsWith("Set your return terms."));
  assert.equal(missing(await listings.listingReadiness(sh.seller.id, row)), false);
  assert.equal(missing(await listings.listingProblems(sh.seller.id, { ...row, status: "DRAFT" })), true);
  assert.equal(missing(await listings.listingProblems(sh.seller.id, { ...row, status: "DRAFT", returnsAccepted: false })), false);
  await db.marketListing.update({ where: { id: row.id }, data: { status: "DRAFT" } });
  const who = { ctx: { seller: sh.seller, userId: sh.owner.id, email: sh.owner.email }, ip: null };
  const sent = await listings.submitListing(who, row.id);
  assert.equal(sent.ok, false);
  assert.equal(missing(sent.problems), true);
  // Saving through the form's request is what fixes it, and saving without them takes them off again.
  const { listingSchema } = await loadTs("src/lib/market/listing-input.ts");
  const input = (returns) => listingSchema({ preview: false }).parse({ type: row.type, title: row.title, description: row.description, categoryId: row.categoryId, priceCents: row.priceCents, returns });
  const { listing } = await listings.saveListing(who, row.id, input({ accepted: true, windowDays: 21, shippingPaidBy: "SELLER", restockingFeeBps: 0, note: null }));
  assert.deepEqual([listing.returnsAccepted, listing.returnWindowDays, listing.returnShippingPaidBy], [true, 21, "SELLER"]);
  const again = await listings.submitListing(who, row.id);
  assert.equal(missing(again.problems ?? []), false);
  const made = await listings.createListing(who, input({ accepted: false }));
  assert.equal(made.returnsAccepted, false);
});
