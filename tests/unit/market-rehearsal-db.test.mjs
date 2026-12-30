// Rehearsal against a real, throwaway Postgres (SP-M6a): the checkout routes and their core, the quote,
// and the switch and list APIs. See _market-db.mjs for how to run it.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { connect, db, disconnect, gateway, quiet, rnd, shop, shownTotal, skip, stubs, terms, toItems, user, variant } from "./_market-db.mjs";
import { loadServer } from "./_market-load.mjs";

const site = { session: null, gw: null };
const LISTS = ["market.rehearsal.buyerEmails", "market.rehearsal.sellerIds"];
const FLAGS = ["market.enabled", "market.stripeMode", "market.automaticTax", "market.checkoutEnabled", "market.bookingEnabled", "market.rehearsal"];
let base, saved, savedEnv, boss, admin;

before(async () => {
  await connect();
  if (skip) return;
  base = {
    ...stubs, "@/lib/auth": { authOptions: {} }, "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "@/lib/market/gateway": { getGateway: async () => site.gw },
  };
  savedEnv = [process.env.VERCEL_ENV, process.env.FNO_MARKET_PROD_UNLOCK];
  saved = await db.setting.findMany({ where: { key: { in: [...FLAGS, ...LISTS] } } });
  [boss, admin] = await Promise.all(["SUPER_ADMIN", "ADMIN"].map(async (adminRole) => db.user.update({ where: { id: (await user()).id }, data: { adminRole } })));
});
after(async () => {
  if (!skip) {
    env(...savedEnv);
    await db.setting.deleteMany({ where: { key: { in: [...FLAGS, ...LISTS] } } });
    if (saved.length > 0) await db.setting.createMany({ data: saved });
  }
  await disconnect();
});

function env(vercel, unlock) {
  for (const [k, v] of [["VERCEL_ENV", vercel], ["FNO_MARKET_PROD_UNLOCK", unlock]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
}
async function settings(rows) {
  await db.setting.deleteMany({ where: { key: { in: [...FLAGS, ...LISTS] } } });
  await db.setting.createMany({ data: Object.entries(rows).map(([key, value]) => ({ key, value })) });
}
const stored = async (key) => (await db.setting.findUnique({ where: { key } }))?.value ?? null;
async function api(route, { as = null, method = "POST", body = {} } = {}) {
  site.session = as;
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, body, query: {}, headers: { "x-forwarded-for": "10.2.2." + rnd() }, socket: {} }, res));
  return res;
}
const verified = async () => db.user.update({ where: { id: (await user()).id }, data: { emailVerified: new Date() } });
const rehearse = (buyers, sellers, over = {}) => settings({ "market.enabled": "1", "market.rehearsal": "1", [LISTS[0]]: JSON.stringify(buyers.map((b) => b.email)), [LISTS[1]]: JSON.stringify(sellers.map((s) => s.seller.id)), ...over });
const pay = async (as, pairs) => api("market/checkout/session", { as, body: { items: toItems(pairs), expectedTotalCents: await shownTotal(toItems(pairs), as?.id), termsDocumentId: terms.documentId, termsBodyHash: terms.bodyHash, agreed: true } });
const refusals = (who) => db.auditLog.findMany({ where: { action: "market.rehearsal.refused", actorId: who.id }, orderBy: { createdAt: "asc" } });

test("checkout: only a listed buyer with a listed seller's items gets a payment page", { skip }, async () => {
  env();
  const [pilot, other, owner, stranger, unverified] = [await shop(), await shop(), await verified(), await verified(), await user()];
  const [mine, theirs] = [await pilot.listing(), await other.listing()];
  site.gw = gateway().gw;
  await rehearse([owner, unverified], [pilot]);
  const closed = async (who, pairs, reason) => {
    const res = await pay(who, pairs);
    assert.deepEqual([res.code, res.body.error], [403, "Checkout isn't open yet."], reason);
    assert.equal(await db.marketOrder.count({ where: { buyerId: who.id } }), 0);
    const last = (await refusals(who)).at(-1);
    assert.deepEqual([last.metadata.reason, last.metadata.buyerId, last.actorEmail], [reason, who.id, null]);
    assert.ok(!JSON.stringify(last).includes("@"), "no email in the row");
  };
  await closed(stranger, [[mine, 1]], "buyer_not_listed");
  await closed(unverified, [[mine, 1]], "email_not_verified");
  await closed(owner, [[theirs, 1]], "seller_not_listed");
  await closed(owner, [[mine, 1], [theirs, 1]], "seller_not_listed");
  assert.equal((await pay(null, [[mine, 1]])).code, 401);
  assert.deepEqual([(await variant(mine)).reservedQty, (await variant(theirs)).reservedQty], [0, 0]);

  const ok = await pay(owner, [[mine, 1]]);
  assert.equal(ok.code, 201, JSON.stringify(ok.body));
  const row = await db.auditLog.findFirst({ where: { action: "market.checkout.created", resourceId: ok.body.orderId } });
  assert.equal(row.metadata.rehearsal, true);

  await settings({ "market.enabled": "1" });
  assert.equal((await pay(owner, [[mine, 1]])).code, 404, "rehearsal off");
  await rehearse([owner], [pilot], { "market.checkoutEnabled": "1" });
  const open = await pay(stranger, [[theirs, 1]]);
  assert.equal(open.code, 201, "checkout on: the lists don't matter");
  assert.equal((await db.auditLog.findFirst({ where: { action: "market.checkout.created", resourceId: open.body.orderId } })).metadata.rehearsal, undefined);
});

test("the core refuses by itself, for goods and for bookings", { skip }, async () => {
  env();
  const [pilot, other, owner, stranger] = [await shop(), await shop(), await verified(), await verified()];
  await rehearse([owner], [pilot], { "market.bookingEnabled": "1" });
  const goods = loadServer("src/lib/market/checkout.ts", base), booking = loadServer("src/lib/market/booking-checkout.ts", base);
  const common = (who) => ({ promoCode: null, terms, buyer: { id: who.id, email: who.email }, by: { actor: { id: who.id, email: who.email }, ip: null }, userAgent: null });
  const deps = { gateway: gateway().gw, automaticTax: false };
  const service = async (s) => (await db.marketListing.findFirstOrThrow({ where: { sellerId: s.seller.id } })).id;
  const [mine, theirs] = [await pilot.listing(), await other.listing()];
  const buy = (who, v) => quiet(() => goods.startMarketCheckout({ ...common(who), items: toItems([[v, 1]]), expectedTotalCents: 6000 }, deps));
  const book = (who, listingId) => quiet(() => booking.startBookingCheckout({ ...common(who), listingId, startAt: new Date(), address: {}, expectedPriceCents: 1, expectedDepositCents: 1 }, deps));
  const closed = (e) => e.code === "checkout_not_open" && e.status === 403;
  await assert.rejects(buy(stranger, mine), closed);
  await assert.rejects(buy(owner, theirs), closed);
  await assert.rejects(book(stranger, await service(pilot)), closed);
  await assert.rejects(book(owner, await service(other)), closed);
  await assert.rejects(book(owner, "no-such-listing"), closed);
  // Past the rehearsal check, the usual rules still apply: these are goods, not a service.
  await assert.rejects(book(owner, await service(pilot)), (e) => !closed(e) && typeof e.code === "string");
  assert.ok((await buy(owner, mine)).url);
  // A pilot seller who is also a listed buyer still can't buy from their own shop.
  const self = await db.user.update({ where: { id: pilot.owner.id }, data: { emailVerified: new Date() } });
  await rehearse([self], [pilot]);
  const again = loadServer("src/lib/market/checkout.ts", base);
  await assert.rejects(quiet(() => again.startMarketCheckout({ ...common(self), items: toItems([[mine, 1]]), expectedTotalCents: 6000 }, deps)), /your own shop/);
});

test("the booking route needs its own switch, and refuses strangers too", { skip }, async () => {
  env();
  const [pilot, stranger] = [await shop(), await verified()];
  await pilot.listing();
  const l = await db.marketListing.findFirstOrThrow({ where: { sellerId: pilot.seller.id } });
  site.gw = gateway().gw;
  const body = { listingId: l.id, startAt: new Date().toISOString(), address: {}, expectedPriceCents: 1, expectedDepositCents: 1, termsDocumentId: terms.documentId, termsBodyHash: terms.bodyHash, agreed: true };
  await rehearse([], [pilot]);
  assert.equal((await api("market/checkout/booking", { as: stranger, body })).code, 404);
  await rehearse([], [pilot], { "market.bookingEnabled": "1" });
  assert.equal((await api("market/checkout/booking", { as: stranger, body })).code, 403);
});

test("production: locked means no checkout, whatever the lists say", { skip }, async () => {
  const [pilot, owner] = [await shop(), await verified()];
  const v = await pilot.listing();
  site.gw = gateway().gw;
  await rehearse([owner], [pilot], { "market.stripeMode": "live", "market.automaticTax": "1" });
  try {
    env("production");
    assert.equal((await pay(owner, [[v, 1]])).code, 404);
    env("production", "1");
    assert.equal((await pay(await verified(), [[v, 1]])).code, 403);
    const past = await pay(owner, [[v, 1]]);
    assert.notEqual(past.body.code, "checkout_not_open", "the listed pair gets past it");
    await db.setting.update({ where: { key: "market.automaticTax" }, data: { value: "0" } });
    assert.equal((await pay(owner, [[v, 1]])).code, 404);
  } finally { env(); }
});

test("the cart quote and the listing page show it only to the right pair", { skip }, async () => {
  env();
  const [pilot, other, owner, stranger] = [await shop(), await shop(), await verified(), await verified()];
  const [mine, theirs] = [await pilot.listing(), await other.listing()];
  site.gw = gateway().gw;
  await rehearse([owner], [pilot]);
  const quote = async (as, v) => (await api("market/cart/quote", { as, body: { items: toItems([[v, 1]]) } })).body;
  assert.deepEqual([(await quote(owner, mine)).problem, (await quote(owner, mine)).totals.totalCents], [null, 6000]);
  for (const [as, v] of [[stranger, mine], [null, mine], [owner, theirs]]) {
    const q = await quote(as, v);
    assert.deepEqual([q.problem, q.totals, q.lines.length], ["Checkout isn't open yet.", null, 1]);
  }
  const page = async (as, v) => {
    site.session = as;
    const { slug } = await db.marketListing.findFirstOrThrow({ where: { variants: { some: { id: v } } } });
    const l = await loadServer("src/lib/market/storefront.ts", base).loadListing(slug, true, { req: {}, res: {}, gaveUp: false });
    return [l.checkoutOpen, l.cartOptions.length];
  };
  assert.deepEqual(await page(owner, mine), [true, 1]);
  for (const [as, v] of [[stranger, mine], [null, mine], [owner, theirs]]) assert.deepEqual(await page(as, v), [false, 0]);
});

const FLAG_API = "admin/market/flags";
const audits = (key) => db.auditLog.findMany({ where: { action: { startsWith: "market." }, resourceId: key, actorId: boss.id }, orderBy: { createdAt: "asc" } });

test("the lists: Super Admin only, checked against real sellers, and audited without an email", { skip }, async () => {
  env();
  await settings({});
  const [pilot, second, test_, person] = [await shop(), await shop(), await shop(), await verified()];
  await db.seller.update({ where: { id: test_.seller.id }, data: { isTest: true } });
  const save = (list, values, as = boss) => api(FLAG_API, { as, body: { list, values } });
  assert.equal((await save("buyerEmails", [person.email], admin)).code, 403);
  assert.equal((await save("nonsense", [])).code, 400);
  assert.match((await save("sellerIds", ["nope"])).body.error, /no seller/);
  assert.match((await save("sellerIds", [test_.seller.id])).body.error, /test seller/);
  assert.match((await save("buyerEmails", ["a", "b"])).body.error, /email/);
  assert.match((await save("buyerEmails", [1, 2, 3, 4, 5, 6].map((n) => n + "@example.test"))).body.error, /up to 5/);
  assert.deepEqual([await stored(LISTS[0]), await stored(LISTS[1]), (await audits(LISTS[0])).length, (await audits(LISTS[1])).length], [null, null, 0, 0]);

  const ok = await save("buyerEmails", [" " + person.email.toUpperCase(), "new-" + rnd() + "@example.test", ""]);
  assert.deepEqual([ok.code, ok.body.changed, ok.body.rehearsal.buyers.map((b) => b.state)], [200, true, ["ready", "no_account"]]);
  assert.equal((await save("buyerEmails", JSON.parse(await stored(LISTS[0])))).body.changed, false);
  await save("buyerEmails", []);
  const rows = await audits(LISTS[0]);
  assert.deepEqual(rows.map((x) => [x.action, x.metadata.from, x.metadata.to, x.metadata.fromCount, x.metadata.toCount, x.metadata.toWithoutAccount]), [
    ["market.rehearsal.list_changed", [], [person.id], 0, 2, 1], ["market.rehearsal.list_changed", [person.id], [], 2, 0, 0],
  ]);
  assert.ok(!JSON.stringify(rows.map((x) => x.metadata)).includes("@"));

  await save("sellerIds", [pilot.seller.id]);
  await save("sellerIds", [pilot.seller.id, second.seller.id]);
  assert.deepEqual((await audits(LISTS[1])).map((x) => [x.metadata.from, x.metadata.to]), [[[], [pilot.seller.id]], [[pilot.seller.id], [pilot.seller.id, second.seller.id]]]);
  const seen = await api(FLAG_API, { as: admin, method: "GET" });
  assert.deepEqual([seen.code, seen.body.canEdit, seen.body.rehearsal.sellers.length], [200, false, 2]);
});

test("the switch: production asks for everything first, and each change is audited", { skip }, async () => {
  const [pilot, owner] = [await shop(), await verified()];
  const turn = (value, as = boss) => api(FLAG_API, { as, body: { key: "market.rehearsal", value } });
  await rehearse([owner], [pilot], { "market.rehearsal": "0", "market.stripeMode": "live", "market.automaticTax": "1" });
  const before = (await audits("market.rehearsal")).length;
  try {
    env("production");
    assert.match((await turn("1")).body.error, /unlocked/);
    env("production", "1");
    assert.equal((await turn("1", admin)).code, 403);
    await db.setting.update({ where: { key: LISTS[1] }, data: { value: "[]" } });
    assert.match((await turn("1")).body.error, /seller/);
    await db.setting.update({ where: { key: LISTS[1] }, data: { value: JSON.stringify([pilot.seller.id]) } });
    assert.equal(await stored("market.rehearsal"), "0");
    const on = await turn("1");
    assert.deepEqual([on.code, on.body.effective.rehearsal, on.body.effective.checkout, await stored("market.rehearsal")], [200, "active", false, "1"]);
    assert.equal((await turn("0")).code, 200);
    assert.deepEqual((await audits("market.rehearsal")).slice(before).map((x) => [x.action, x.metadata.from, x.metadata.to]), [["market.flag.changed", "0", "1"], ["market.flag.changed", "1", "0"]]);
  } finally { env(); }
});

test("opening checkout to everyone ends the rehearsal, so switching checkout off again doesn't bring the list back", { skip }, async () => {
  const [pilot, owner] = [await shop(), await verified()];
  await rehearse([owner], [pilot], { "market.rehearsal": "1", "market.checkoutEnabled": "0" });
  const before = (await audits("market.rehearsal")).length;
  const set = (key, value) => api(FLAG_API, { as: boss, body: { key, value } });
  assert.equal((await set("market.checkoutEnabled", "1")).code, 200);
  assert.equal(await stored("market.rehearsal"), "0");
  assert.equal(await stored("market.checkoutEnabled"), "1");
  const rows = (await audits("market.rehearsal")).slice(before);
  assert.deepEqual(rows.map((x) => [x.metadata.from, x.metadata.to, x.metadata.reason]), [["1", "0", "checkout opened to everyone"]]);
  // An emergency switch-off afterwards leaves checkout closed to everyone, not open to the list.
  assert.equal((await set("market.checkoutEnabled", "0")).code, 200);
  assert.equal(await stored("market.rehearsal"), "0");
});
