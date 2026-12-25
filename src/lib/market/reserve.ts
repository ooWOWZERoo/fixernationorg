// Seller reserves. Part of a new seller's earnings on an order is kept back at the first
// payout, used first when a refund comes in, and what's left is paid when its time is up.
// This is the only file that writes them. Every move is a ledger journal and an audit
// entry in the same transaction. Call lockOrder() before the functions that take a tx.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { collectedCents, collectedPart } from "./booking-core";
import { errorKind } from "./connect-errors";
import { postJournal } from "./ledger";
import type { JournalEntryInput } from "./ledger-core";
import { lockOrder } from "./order-changes";
import { arePayoutsPaused } from "./payout-pause";
import { getPolicyNumber } from "./policy";
import { reserveCovers, reserveFor, reserveLeft, reserveReleaseAt } from "./reserve-core";
import type { PayoutBy } from "./transfers";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
const audited = (by: PayoutBy) => (by === "system" ? { actor: "system" as const } : by);
const actorOf = (by: PayoutBy) => (by === "system" ? ("system" as const) : by.actor);

interface Part {
  orderId: string;
  subOrderId: string;
  sellerId: string;
}

/** Positive `cents` go into the reserve, negative ones come out. */
function moveEntries(p: Part, type: "RESERVE_HOLD" | "RESERVE_RELEASE" | "REFUND", cents: number, memo: string): JournalEntryInput[] {
  const shared = { type, orderId: p.orderId, subOrderId: p.subOrderId, sellerId: p.sellerId, memo };
  return [{ ...shared, account: "SELLER_PAYABLE", amountCents: cents }, { ...shared, account: "SELLER_RESERVE", amountCents: -cents }];
}

/**
 * Keeps the reserve back, once, when a part is about to be paid for the first time.
 * `payableCents` is the most it can be. Returns what was kept: zero for a seller who isn't
 * new, for terms without a reserve, and while either policy value isn't set.
 */
export async function holdReserve(tx: Tx, a: { subOrderId: string; payableCents: number; by: PayoutBy }): Promise<number> {
  const sub = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: a.subOrderId },
    select: {
      orderId: true, sellerId: true, status: true, payoutEligibleAt: true, itemsCents: true, platformFeeCents: true, fixedFeeCents: true, lines: true,
      seller: { select: { tier: true } }, order: { select: { simulated: true, payments: { select: { status: true, amountCents: true } } } }, reserve: { select: { id: true } },
      transfers: { where: { status: { not: "FAILED" } }, select: { id: true }, take: 1 },
    },
  });
  // A completed part had its first payout already, even if all of it went to an older debt.
  const isFirst = sub.status === "DELIVERED" && sub.transfers.length === 0 && sub.reserve === null;
  if (!isFirst || sub.payoutEligibleAt === null || sub.seller.tier !== "NEW") return 0;
  const policy = { bps: await getPolicyNumber("reserves.newSellerBps", tx), releaseDays: await getPolicyNumber("reserves.releaseDays", tx) };
  // A booking may only have had its deposit paid. Nothing is kept from money that never came in.
  const { lines } = sub.lines.some((l) => l.type === "SERVICE") ? collectedPart(sub, collectedCents(sub.order.payments)) : sub;
  const cents = Math.min(reserveFor(lines, policy), a.payableCents);
  if (cents <= 0 || policy.releaseDays === null) return 0;
  const { simulated } = sub.order;
  const part = { orderId: sub.orderId, subOrderId: a.subOrderId, sellerId: sub.sellerId };
  const releaseAt = reserveReleaseAt(sub.payoutEligibleAt, policy.releaseDays);
  const { id } = await tx.marketSellerReserve.create({ data: { subOrderId: a.subOrderId, sellerId: sub.sellerId, heldCents: cents, releaseAt, simulated }, select: { id: true } });
  await postJournal({ journalId: "reserve:" + id + ":held", simulated, entries: moveEntries(part, "RESERVE_HOLD", cents, "Kept back from a new seller's payout") }, { tx, actor: actorOf(a.by) });
  await marketAuditTx(tx, "market.reserve.held", { ...audited(a.by), resource: "MarketSellerReserve", resourceId: id, metadata: { ...part, amountCents: cents, rateBps: policy.bps, releaseDays: policy.releaseDays, releaseAt, simulated } });
  return cents;
}

/**
 * Uses the reserve for something the seller has to carry, before anything is taken back
 * from them. `ref` names what it's for, such as refund:<id>, and counts once: asking again
 * gives the same answer and moves nothing. Returns how much was covered.
 */
export async function consumeReserve(tx: Tx, a: { subOrderId: string; ref: string; cents: number; by: PayoutBy }): Promise<number> {
  const r = await tx.marketSellerReserve.findUnique({ where: { subOrderId: a.subOrderId }, include: { subOrder: { select: { orderId: true } } } });
  if (!r) return 0;
  const journalId = "reserve:" + r.id + ":used:" + a.ref;
  const before = await tx.marketLedgerEntry.findFirst({ where: { journalId, account: "SELLER_RESERVE" }, select: { amountCents: true } });
  if (before) return before.amountCents;
  const cents = reserveCovers(a.cents, r);
  if (cents === 0) return 0;
  const part = { orderId: r.subOrder.orderId, subOrderId: r.subOrderId, sellerId: r.sellerId };
  const leftCents = reserveLeft(r) - cents;
  await tx.marketSellerReserve.update({ where: { id: r.id }, data: { consumedCents: { increment: cents }, ...(leftCents === 0 ? { status: "CONSUMED" } : {}) } });
  await postJournal({ journalId, simulated: r.simulated, entries: moveEntries(part, "REFUND", -cents, "Paid from the seller's reserve") }, { tx, actor: actorOf(a.by) });
  await marketAuditTx(tx, "market.reserve.consumed", { ...audited(a.by), resource: "MarketSellerReserve", resourceId: r.id, metadata: { ...part, amountCents: cents, leftCents, ref: a.ref, simulated: r.simulated } });
  return cents;
}

/** Due, with nothing in the way: a hold or an unfinished refund may still need the money. */
const releasable = (now: Date): Prisma.MarketSellerReserveWhereInput => ({
  status: "HELD", releaseAt: { lte: now },
  subOrder: { holds: { none: { releasedAt: null } }, order: { refunds: { none: { settledAt: null } } } },
});

async function releaseReserve(id: string, a: { now: Date; by: PayoutBy }): Promise<number> {
  return db.$transaction(async (tx) => {
    const head = await tx.marketSellerReserve.findUniqueOrThrow({ where: { id }, select: { subOrder: { select: { orderId: true } } } });
    await lockOrder(tx, head.subOrder.orderId);
    if (await arePayoutsPaused(tx)) return 0;
    const r = await tx.marketSellerReserve.findFirst({ where: { id, ...releasable(a.now) } });
    if (!r) return 0;
    const cents = reserveLeft(r);
    const part = { orderId: head.subOrder.orderId, subOrderId: r.subOrderId, sellerId: r.sellerId };
    await tx.marketSellerReserve.update({ where: { id }, data: { releasedCents: { increment: cents }, status: "RELEASED" } });
    await postJournal({ journalId: "reserve:" + id + ":released", simulated: r.simulated, entries: moveEntries(part, "RESERVE_RELEASE", -cents, "Reserve released to the seller") }, { tx, actor: actorOf(a.by) });
    await marketAuditTx(tx, "market.reserve.released", { ...audited(a.by), resource: "MarketSellerReserve", resourceId: id, metadata: { ...part, amountCents: cents, consumedCents: r.consumedCents, releaseAt: r.releaseAt, simulated: r.simulated } });
    return cents;
  }, TX_OPTIONS);
}

export interface ReleaseReport {
  released: number;
  cents: number;
  more: boolean;
}

/** Hands reserves whose time is up back to what the seller is owed. The payout run then sends them like any other earnings. Asks Stripe for nothing. */
export async function releaseDueReserves(a: { now: Date; by: PayoutBy; limit: number; stopAt: number }): Promise<ReleaseReport> {
  const report: ReleaseReport = { released: 0, cents: 0, more: false };
  if (await arePayoutsPaused()) return report;
  const due = await db.marketSellerReserve.findMany({ where: releasable(a.now), orderBy: [{ releaseAt: "asc" }, { id: "asc" }], take: a.limit + 1, select: { id: true } });
  report.more = due.length > a.limit;
  for (const { id } of due.slice(0, a.limit)) {
    if (Date.now() > a.stopAt) return { ...report, more: true };
    try {
      const cents = await releaseReserve(id, a);
      if (cents === 0) continue;
      report.released += 1;
      report.cents += cents;
    } catch (err) {
      console.error("[market] reserve not released:", id, errorKind(err));
    }
  }
  return report;
}
