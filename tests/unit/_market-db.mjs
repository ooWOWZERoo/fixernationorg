// Test helper (not a test). A real, throwaway Postgres and the things a marketplace
// order needs in it. Skipped unless MARKET_TEST_PG_URL is set, and it only accepts a
// local address, so it can't reach a shared database:
//   docker run -d --rm --name market-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16
//   export MARKET_TEST_PG_URL=postgresql://postgres:pw@127.0.0.1:55432/postgres
//   DATABASE_URL=$MARKET_TEST_PG_URL DIRECT_URL=$MARKET_TEST_PG_URL npx prisma db push --skip-generate
// (The full migration history doesn't build from an empty database, so db push it is. That leaves
// out the triggers and partial indexes; run those statements from the market migrations to add them.)
import { createHash, randomBytes } from "node:crypto";
import { loadServer, loadTs } from "./_market-load.mjs";

const url = process.env.MARKET_TEST_PG_URL;
export const skip = url ? false : "MARKET_TEST_PG_URL isn't set";
if (url && !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("MARKET_TEST_PG_URL must be a local database");

export let db, stubs, lib, stock, docs, quoteLib, terms;
let createSimulatedGateway, turn;
/** Every email that would have gone out. */
export const mails = [];
/** No e in it: "fee" is a word some tests make sure a buyer never sees. */
export const rnd = () => randomBytes(6).toString("hex").replace(/e/g, "x");
const BODY = "DRAFT, not counsel reviewed.\n\nTest terms.";
const HASH = createHash("sha256").update(BODY).digest("hex");

export async function connect() {
  if (skip) return;
  const { PrismaClient } = await import("@prisma/client");
  // Test files run at the same time but share the database and its settings, so they take turns.
  turn = new PrismaClient({ datasourceUrl: url + "?connection_limit=1" });
  await turn.$queryRaw`SELECT 1 AS mine FROM pg_advisory_lock(727272)`;
  db = new PrismaClient({ datasourceUrl: url + "?connection_limit=40" });
  stubs = { "@/lib/db": { db }, "@/lib/email": { sendTransactionalEmail: async (m) => void mails.push(m) } };
  // The gateway and the server code have to share these, or instanceof fails.
  stubs["@/lib/market/errors"] = await loadTs("src/lib/market/errors.ts");
  lib = { ...loadServer("src/lib/market/checkout.ts", stubs), ...loadServer("src/lib/market/reservations.ts", stubs) };
  stock = await loadTs("src/lib/market/listing-stock.ts");
  docs = loadServer("src/lib/market/documents.ts", stubs);
  quoteLib = loadServer("src/lib/market/quote.ts", stubs);
  ({ createSimulatedGateway } = await loadTs("src/lib/market/gateway/simulated-core.ts"));
  await db.setting.upsert({ where: { key: "market.rules.reservationMinutes" }, create: { key: "market.rules.reservationMinutes", value: "30" }, update: {} });
  if (!(await db.commercialTerms.findFirst({ where: { scope: "GLOBAL" } }))) {
    await db.commercialTerms.create({ data: { scope: "GLOBAL", version: 1, takeRateBps: 1500, processingPaidBy: "SELLER", commissionFundedBy: "PLATFORM", memberDiscountFundedBy: "PLATFORM", effectiveFrom: new Date("2026-01-01"), createdBy: "test" } });
  }
  const doc = (await docs.latestBuyerTerms()) ?? (await db.marketDocument.create({ data: { kind: "BUYER_TERMS", version: 1, title: "Terms", body: BODY, bodyHash: HASH, status: "PUBLISHED", publishedAt: new Date(), createdBy: "test" } }));
  terms = { documentId: doc.id, bodyHash: doc.bodyHash };
  // Checkouts left by an earlier run belong to a gateway that's gone. Keep the sweeps off them.
  await db.marketPayment.updateMany({ where: { status: "OPEN" }, data: { expiresAt: new Date(Date.now() + 9e9) } });
}
export async function disconnect() {
  await db?.$disconnect();
  await turn?.$disconnect();
}

export const user = () => db.user.create({ data: { email: "u-" + rnd() + "@example.test", name: "Test" } });

export async function shop() {
  const owner = await user();
  const seller = await db.seller.create({
    data: {
      ownerUserId: owner.id, displayName: "Shop " + rnd(), slug: "shop-" + rnd(), status: "ACTIVE", createdByAdminId: "test", agreementAcceptedVersion: 1,
      stripeAccountId: "acct_sim_" + rnd(), stripeSimulated: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, members: { create: { userId: owner.id, role: "OWNER" } },
    },
  });
  const category = await db.marketCategory.create({ data: { slug: "c-" + rnd(), name: "Goods", taxCode: "txcd_99999999" } });
  const listing = async ({ priceCents = 5000, shipping = 1000, stockQty = 10 } = {}) => {
    const profile = await db.shippingProfile.create({ data: { sellerId: seller.id, name: "Flat", flatRateCents: shipping, handlingDays: 2, shipFromZip: "17013" } });
    const l = await db.marketListing.create({
      data: { sellerId: seller.id, type: "GOODS_PHYSICAL", status: "APPROVED", title: "Item " + rnd(), slug: "i-" + rnd(), description: "x", categoryId: category.id, priceCents, shippingProfileId: profile.id, variants: { create: { label: "Default", stockQty } } },
      include: { variants: true },
    });
    return l.variants[0].id;
  };
  return { owner, seller, listing };
}

/** The simulated Stripe with a memory of its own. `sent` has every checkout it was asked for. */
export function gateway() {
  const map = new Map();
  // The shops made by shop() finished their Stripe setup before this gateway existed.
  const account = (k) => (k.startsWith("market.sim.acct_sim_") ? JSON.stringify({ id: k.slice("market.sim.".length), detailsSubmitted: true, chargesEnabled: true, payoutsEnabled: true, transfersActive: true, requirementsDue: [], disabledReason: null }) : null);
  const store = { get: async (k) => map.get(k) ?? account(k), set: async (k, v) => void map.set(k, v), list: async (prefix) => [...map].filter(([k]) => k.startsWith(prefix)).map(([, v]) => v) };
  const gw = createSimulatedGateway(store, async () => {}, () => Date.now());
  const sent = [];
  return { store, sent, gw: { ...gw, createCheckoutSession: (i) => { sent.push(i); return gw.createCheckoutSession(i); } } };
}

export async function promo(discountType, discountValue) {
  const code = "T" + rnd().toUpperCase();
  const a = await db.affiliateAssignment.create({ data: { userId: (await user()).id, affiliateType: "AFFILIATE", status: "ACTIVE", assignedBy: "test" } });
  await db.promoCode.create({ data: { code, affiliateId: a.id, discountType, discountValue, stripeCouponId: "co_" + rnd() } });
  return code;
}

export const toItems = (pairs) => pairs.map(([variantId, quantity]) => ({ variantId, quantity }));

export async function quiet(fn) {
  const real = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = real; }
}

/** What the checkout page would show if nothing were sold out. 0 when there's no total to show. */
export async function shownTotal(items, buyerId, promoCode, simulated = true) {
  const plenty = { findMany: async (a) => (await db.marketListingVariant.findMany(a)).map((v) => ({ ...v, stockQty: null })) };
  const client = new Proxy({}, { get: (_t, k) => (k === "marketListingVariant" ? plenty : db[k]) });
  try {
    const promo = await quoteLib.loadPromo(promoCode);
    return (await quoteLib.quoteMarketCart(items, { buyerId, simulated, promo, now: new Date(), client })).sellable?.discounted.totalCents ?? 0;
  } catch { return 0; }
}

export const start = (buyer, pairs, gw, over = {}) =>
  quiet(async () => lib.startMarketCheckout(
    { items: toItems(pairs), promoCode: null, expectedTotalCents: await shownTotal(toItems(pairs), buyer.id, over.promoCode, gw.kind !== "live"), terms, buyer: { id: buyer.id, email: buyer.email }, by: { actor: { id: buyer.id, email: buyer.email }, ip: "1.2.3.4" }, userAgent: "test", ...over },
    { gateway: gw, automaticTax: false },
  ));
export const variant = (id) => db.marketListingVariant.findUniqueOrThrow({ where: { id } });
export const order = (id) => db.marketOrder.findUniqueOrThrow({ where: { id }, include: { subOrders: { include: { lines: true } }, payments: true, acceptances: true } });
