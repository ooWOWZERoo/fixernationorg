// Test helper (not a test). Paid, delivered marketplace orders and a Stripe that can be told to misbehave,
// for the payout and refund tests. See _market-db.mjs for the database.
import { connect, db, gateway, order, promo, quiet, rnd, shop, skip, start, stubs, user } from "./_market-db.mjs";
import { loadServer, loadTs } from "./_market-load.mjs";

export const DAY = 86_400_000;
export let base, sim, finalize, fulfil, payout, refund, webhook, holds, fees, buyer, superAdmin, plainAdmin;
/** What getGateway() gives the code under test, and how often it was asked. */
export const site = { session: null, gw: null, asked: 0 };
export const RULES = { autoDeliveryDays: "14", payoutDelayDays: "7", newSellerDelayDays: "14", newSellerPeriodDays: "90", payoutCadence: "weekly:MON" };

export async function prepare() {
  await connect();
  if (skip) return;
  sim = await loadTs("src/lib/market/gateway/simulated-pay.ts");
  base = {
    ...stubs,
    "@/lib/auth": { authOptions: {} },
    "next-auth": { getServerSession: async () => site.session && { user: site.session } },
    "@/lib/rate-limit": { checkRateLimit: async () => ({ allowed: true }), getClientIp: () => "1.2.3.4" },
    // The marketplace is off in all of these tests. Money that was already earned or owed still moves.
    "@/lib/market/flags": { getMarketFlags: async () => ({ enabled: false, stripeMode: "simulated" }), isMarketEnabled: async () => false, marketEnv: () => ({}) },
    "@/lib/market/gateway": { getGateway: async () => { site.asked += 1; if (!site.gw) throw new Error("the gateway must not be used"); return site.gw; } },
  };
  finalize = loadServer("src/lib/market/finalize.ts", base).finalizeMarketPayment;
  fees = loadServer("src/lib/market/processing-fee.ts", base);
  fulfil = loadServer("src/lib/market/fulfilment.ts", base);
  payout = { ...loadServer("src/lib/market/payout.ts", base), ...loadServer("src/lib/market/payout-views.ts", base) };
  refund = loadServer("src/lib/market/refund.ts", base);
  webhook = loadServer("src/lib/market/webhook.ts", base);
  holds = loadServer("src/lib/market/holds.ts", base);
  buyer = await user();
  const adminUser = async (adminRole) => db.user.update({ where: { id: (await user()).id }, data: { adminRole } });
  [superAdmin, plainAdmin] = [await adminUser("SUPER_ADMIN"), await adminUser("ADMIN")];
  for (const [name, value] of Object.entries(RULES)) await db.setting.upsert({ where: { key: "market.rules." + name }, create: { key: "market.rules." + name, value }, update: { value } });
  // Work an earlier run left open belongs to a gateway that's gone.
  await db.marketTransfer.updateMany({ where: { status: "PENDING" }, data: { status: "FAILED" } });
  await db.marketTransferReversal.updateMany({ where: { status: "PENDING" }, data: { status: "FAILED" } });
  await db.marketRefund.updateMany({ where: { OR: [{ settledAt: null }, { status: "PROCESSING" }] }, data: { settledAt: new Date(), status: "FAILED" } });
}

export const by = () => ({ actor: { id: superAdmin.id, email: superAdmin.email }, ip: "1.2.3.4" });

/**
 * One Stripe for a whole test. `fault` is asked before and after every call that moves
 * money: throw from it to fail the call, either before Stripe acts or after.
 */
export function stripe() {
  const g = gateway();
  const calls = [];
  const s = { ...g, calls, fault: null };
  const wrapped = Object.fromEntries(["createTransfer", "createTransferReversal", "createRefund"].map((name) => [name, async (input) => {
    calls.push({ name, input });
    s.fault?.({ name, input, when: "before" });
    const out = await g.gw[name](input);
    s.fault?.({ name, input, when: "after" });
    return out;
  }]));
  s.gw = { ...g.gw, ...wrapped };
  s.made = (name) => calls.filter((c) => c.name === name);
  return s;
}
// ---- A Stripe that says it's the live kind ----

const swap = (v, from, to) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replaceAll(from, to)));
export const toSim = (v) => swap(v, "_tst_", "_sim_");
export const toLive = (v) => swap(v, "_sim_", "_tst_");
export const WRITES = ["createConnectAccount", "createAccountLink", "createTransfer", "createTransferReversal", "createRefund", "createCheckoutSession", "expireCheckoutSession"];

/** The simulated Stripe with real-looking ids, dates on its balance transactions, and charges among them. */
export function live() {
  const s = stripe();
  const inner = s.gw;
  const dates = new Map();
  s.extra = [];
  s.asked = [];
  const simulated = async () => toLive((await inner.listBalanceTransactions({ limit: 100_000 })).data);
  const gw = { kind: "live" };
  for (const [name, fn] of Object.entries(inner)) {
    if (typeof fn !== "function") continue;
    gw[name] = async (input) => {
      try { return toLive(await fn(toSim(input))); }
      finally { if (WRITES.includes(name)) for (const t of await simulated()) if (!dates.has(t.id)) dates.set(t.id, Date.now()); }
    };
  }
  gw.listBalanceTransactions = async ({ sourceId, createdFrom = 0, createdTo = Infinity, startingAfter, limit = 10 } = {}) => {
    if (sourceId) s.asked.push(sourceId);
    const all = [...(await simulated()).map((t) => ({ ...t, at: dates.get(t.id) })), ...s.extra]
      .filter((t) => (sourceId ? t.sourceId === sourceId : t.at / 1000 >= createdFrom && t.at / 1000 < createdTo)).sort((a, b) => (a.id < b.id ? -1 : 1));
    const rest = startingAfter ? all.filter((t) => t.id > startingAfter) : all;
    return { data: rest.slice(0, limit), hasMore: rest.length > limit };
  };
  const { listTransfers } = gw;
  gw.listTransfers = async ({ createdFrom = 0, createdTo = Infinity, ...input } = {}) => {
    const sentAt = new Map((await simulated()).filter((t) => t.type === "transfer").map((t) => [t.sourceId, dates.get(t.id) / 1000]));
    const page = await listTransfers(input);
    return { ...page, data: page.data.filter((t) => sentAt.get(t.id) >= createdFrom && sentAt.get(t.id) < createdTo) };
  };
  s.gw = gw;
  s.live = true;
  s.txn = (t) => s.extra.push({ id: "txn_tst_" + rnd(), at: Date.now(), feeCents: 0, amountCents: t.netCents, transferGroup: null, paymentIntentId: null, transferId: null, chargeId: null, ...t });
  return s;
}

/** A shop that's set up with the real Stripe. */
export async function liveShop(isTest = false) {
  const sh = await shop();
  await db.seller.update({ where: { id: sh.seller.id }, data: { stripeSimulated: false, isTest, stripeAccountId: toLive(sh.seller.stripeAccountId) } });
  return sh;
}

/** Payout sweeps in the other test files must not find real orders. Call it when a file that makes them is done. */
export const parkLive = async () => void (await db?.marketSubOrder.updateMany({ where: { order: { simulated: false } }, data: { payoutEligibleAt: new Date(Date.UTC(2200, 0, 1)) } }));

/** What a dropped connection looks like: Stripe may or may not have done it. */
export const timeout = () => Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" });
export const refusal = (code) => Object.assign(new Error("no"), { type: "StripeInvalidRequestError", code, statusCode: 400 });

/** An affiliate's code worth `cents` off, paying `rate` (0.05 is 5%) on marketplace sales. */
export async function code(cents, rate) {
  const c = await promo("FLAT", String(cents / 100));
  const { affiliateId } = await db.promoCode.findUniqueOrThrow({ where: { code: c } });
  if (rate) await db.commissionRule.create({ data: { affiliateId, name: "Market", type: "PERCENTAGE", rate, appliesTo: "MARKET", active: true, pendingDays: 0 } });
  return c;
}

/** A paid order. `items` is one [listing options, quantity] list per shop. */
export async function paid(s, { shops, items = [[{}, 1]], promoCode = null, who = buyer, feePending = false } = {}) {
  const sellers = shops ?? [await (s.live ? liveShop() : shop())];
  const pairs = [];
  for (const sh of sellers) for (const [opts, qty] of items) pairs.push([await sh.listing(opts), qty]);
  const { orderId } = await start(who, pairs, s.gw, { promoCode });
  const o = await order(orderId);
  const sessionId = o.payments[0].stripeCheckoutSessionId;
  await sim.paySimulatedSession(s.store, { sessionId: s.live ? toSim(sessionId) : sessionId, transferGroup: o.transferGroup, feePending });
  await quiet(() => finalize(s.gw, sessionId));
  const after = await order(orderId);
  const subs = [...after.subOrders].sort((a, b) => sellers.findIndex((x) => x.seller.id === a.sellerId) - sellers.findIndex((x) => x.seller.id === b.sellerId));
  return { orderId, subs, sub: subs[0].id, sellers, seller: sellers[0].seller, owner: sellers[0].owner, payment: after.payments[0], variants: pairs.map(([v]) => v) };
}

/** Moves a part to delivered with its payout wait over. */
export async function deliver(subOrderId, { eligibleAt = new Date(Date.now() - DAY) } = {}) {
  await db.marketSubOrder.update({ where: { id: subOrderId }, data: { status: "DELIVERED", acceptedAt: new Date(), shippedAt: new Date(), carrier: "UPS", trackingNumber: "1Z999", deliveredAt: new Date(), deliveredBy: "ADMIN", payoutEligibleAt: eligibleAt } });
}

export async function sold(s, opts = {}) {
  const o = await paid(s, opts);
  for (const x of o.subs) await deliver(x.id);
  return o;
}

let nonces = 0;
/** What a Super Admin's refund form sends. With no amounts it's everything that's left. */
export async function giveBack(s, o, { lines, shipping, waive = false, parts, nonce, expectedCents } = {}) {
  const core = loadServer("src/lib/market/refund-core.ts", base);
  const all = await db.marketSubOrder.findMany({ where: { orderId: o.orderId, ...(parts ? { id: { in: parts } } : {}) }, include: { lines: true } });
  const request = lines || shipping ? { lines: lines ?? [], shipping: shipping ?? [] } : core.everythingLeft(all);
  const preview = await refund.previewRefund({ orderId: o.orderId, request, waive }).catch((e) => { if (expectedCents === undefined) throw e; return null; });
  const result = await quiet(() => refund.startRefund({
    orderId: o.orderId, request, reason: "It arrived broken", waiverReason: waive ? "Our mistake" : null, nonce: nonce ?? "n-" + rnd() + nonces++, expectedCents: expectedCents ?? preview.amountCents, by: by(),
  }, async () => s.gw));
  return { ...result, preview };
}
export const refunds = (orderId) => db.marketRefund.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
export const reversals = (subOrderId) => db.marketTransferReversal.findMany({ where: { transfer: { subOrderId } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
export const event = (s, type, object) => quiet(() => webhook.handleMarketEvent({ id: "evt_" + rnd(), type, data: { object } }, async () => s.gw));

export const pay = (s, subOrderId, over = {}) => quiet(() => payout.payPart(s.gw, { subOrderId, now: new Date(), by: "system", ...over }));
export const sweep = (s, over = {}) => quiet(() => payout.runPayoutSweep({ force: true, limit: 500, loadGateway: async () => s.gw, ...over }));

export const owed = async (subOrderId) => 0 - ((await db.marketLedgerEntry.aggregate({ where: { subOrderId, account: "SELLER_PAYABLE" }, _sum: { amountCents: true } }))._sum.amountCents ?? 0);
export const account = async (orderId, name) => (await db.marketLedgerEntry.aggregate({ where: { orderId, account: name }, _sum: { amountCents: true } }))._sum.amountCents ?? 0;
export const transfers = (subOrderId) => db.marketTransfer.findMany({ where: { subOrderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
export const audits = (resourceId, action) => db.auditLog.findMany({ where: { resourceId, ...(action ? { action } : {}) } });

/** Every journal on these orders adds up to zero, and money that moved at Stripe says where. */
export async function checkLedger(assert, ...orderIds) {
  for (const orderId of orderIds) {
    const ids = await db.marketLedgerEntry.findMany({ where: { orderId }, distinct: ["journalId"], select: { journalId: true } });
    for (const { journalId } of ids) {
      const rows = await db.marketLedgerEntry.findMany({ where: { journalId } });
      assert.equal(rows.reduce((n, r) => n + r.amountCents, 0), 0, journalId);
      for (const r of rows) if (["PLATFORM_CASH", "PAYOUT_CLEARING", "REFUND_CLEARING"].includes(r.account)) assert.ok(r.stripeRef, journalId + " " + r.account + " has no Stripe id");
    }
  }
}

/** Calls an API route the way Next does. */
export async function api(route, { as = null, id, method = "POST", body = {}, query = {} } = {}) {
  site.session = as;
  const handler = loadServer("src/pages/api/" + route + ".ts", base).default;
  const res = { code: 200, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await quiet(() => handler({ method, query: id ? { ...query, id } : query, body, headers: {}, socket: {} }, res));
  return res;
}
export { db, order, quiet, rnd, shop, skip, user };
