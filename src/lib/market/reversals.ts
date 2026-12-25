// Takes money back from a seller after a refund or a lost bank dispute. Works like a transfer: saved
// first, then asked for, then put in the ledger, and looked up by our own id if a run was cut off.
// The seller's reserve on the order is used before that. What Stripe can't take back stays
// owed, and comes out of the seller's next payout (R9).
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { stageOf } from "./chargeback-core";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { idempotencyKeyFor } from "./gateway/guards";
import type { StripeGateway, TransferReversalInfo } from "./gateway/types";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { planReversals, reversalEntries } from "./refund-core";
import { consumeReserve } from "./reserve";
import { reserveCovers } from "./reserve-core";
import { STALE_MS, TX_OPTIONS, actorOf, assertSameMode, audited, findInPages, newId, owedOn, resumeTransfers, type PayoutBy, type SendResult } from "./transfers";

export interface TakeBack {
  refundId: string;
  orderId: string;
  subOrderId: string;
  /** What this refund took from the seller, after any waiver. */
  refundCents: number;
}

/** Uses the reserve, then plans and sends the reversals, for one part of a refund. False when Stripe's answer isn't clear yet. */
export async function takeBack(gateway: StripeGateway, a: TakeBack, by: PayoutBy): Promise<boolean> {
  // A payout that may be on its way has to be known first, or its money would be missed.
  if (!(await resumeTransfers(gateway, { subOrderIds: [a.subOrderId], now: new Date(), by }))) return false;
  const fresh = new Set(await plan(a, by));
  const open = await db.marketTransferReversal.findMany({ where: { refundId: a.refundId, status: "PENDING", transfer: { subOrderId: a.subOrderId } }, orderBy: { createdAt: "asc" }, select: { id: true } });
  let clear = true;
  for (const r of open) if ((await sendReversal(gateway, r.id, { resumed: !fresh.has(r.id), by })) === "waiting") clear = false;
  return clear;
}

/** Once per refund and part: running it again finds the rows and adds nothing. */
async function plan(a: TakeBack, by: PayoutBy): Promise<string[]> {
  return db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    // The bank may have sent it back since this run started.
    if ((await tx.marketRefund.findUniqueOrThrow({ where: { id: a.refundId }, select: { status: true } })).status === "FAILED") return [];
    if (await tx.marketTransferReversal.findFirst({ where: { refundId: a.refundId, transfer: { subOrderId: a.subOrderId } }, select: { id: true } })) return [];
    return (await planTakeBack(tx, { orderId: a.orderId, subOrderId: a.subOrderId, cents: a.refundCents, cause: { refundId: a.refundId } }, by)).ids;
  }, TX_OPTIONS);
}

export interface PlanTakeBack {
  orderId: string;
  subOrderId: string;
  /** What the seller has to carry. */
  cents: number;
  cause: { refundId: string } | { chargebackId: string };
  /** Takes it back before the seller owes it: the money then waits with us, behind a hold. The reserve isn't touched. */
  ahead?: boolean;
}

/**
 * The seller's reserve first, then what we sent them. It saves the reversals and the caller sends
 * them once the transaction is over. What neither covers stays owed (R9). Call lockOrder() first.
 */
export async function planTakeBack(tx: Prisma.TransactionClient, a: PlanTakeBack, by: PayoutBy): Promise<{ ids: string[]; reserveCents: number }> {
  const transfers = await tx.marketTransfer.findMany({
    where: { subOrderId: a.subOrderId, status: "SENT" }, orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    select: { id: true, sellerId: true, amountCents: true, reversedCents: true, simulated: true, reversals: { where: { status: "PENDING" }, select: { amountCents: true } } },
  });
  const pending = (t: (typeof transfers)[number]) => t.reversals.reduce((n, r) => n + r.amountCents, 0);
  // Ahead of a loss, only what isn't with us anyway: not what we still owe them, and not their reserve.
  const uncovered = async () => {
    const missing = a.cents - Math.max(0, await owedOn(tx, a.subOrderId));
    return missing - reserveCovers(missing, await tx.marketSellerReserve.findUnique({ where: { subOrderId: a.subOrderId } }));
  };
  const debt = async () => (a.ahead ? uncovered() : 0 - (await owedOn(tx, a.subOrderId)) - transfers.reduce((n, t) => n + pending(t), 0));
  const ref = "refundId" in a.cause ? "refund:" + a.cause.refundId : "chargeback:" + a.cause.chargebackId;
  const reserveCents = a.ahead ? 0 : await consumeReserve(tx, { subOrderId: a.subOrderId, ref, cents: Math.min(a.cents, await debt()), by });
  const pieces = planReversals({ refundCents: a.cents - reserveCents, debtCents: await debt(), transfers: transfers.map((t) => ({ id: t.id, leftCents: t.amountCents - t.reversedCents - pending(t) })) });
  const ids: string[] = [];
  for (const p of pieces) {
    const id = newId("mtv_");
    await tx.marketTransferReversal.create({ data: { id, transferId: p.transferId, ...a.cause, amountCents: p.cents } });
    await marketAuditTx(tx, "market.reversal.planned", { ...audited(by), resource: "MarketTransferReversal", resourceId: id, metadata: { ...a.cause, orderId: a.orderId, subOrderId: a.subOrderId, transferId: p.transferId, amountCents: p.cents, simulated: transfers[0].simulated } });
    ids.push(id);
  }
  return { ids, reserveCents };
}

/**
 * Reversals a run left open and whose refund has nothing else to do, whatever became of it:
 * one can still be open when the bank sends the refund back. The rest belong to takeBack().
 */
export const strandedReversals = (a: { limit?: number; refundId?: string; chargebackId?: string; subOrderId?: string }) =>
  db.marketTransferReversal.findMany({
    where: { status: "PENDING", OR: [{ refundId: null }, { refund: { settledAt: { not: null } } }], ...(a.refundId ? { refundId: a.refundId } : {}), ...(a.chargebackId ? { chargebackId: a.chargebackId } : {}), ...(a.subOrderId ? { transfer: { subOrderId: a.subOrderId } } : {}) },
    orderBy: { createdAt: "asc" }, take: a.limit, select: { id: true, transfer: { select: { simulated: true } } },
  });

export const resumeReversal = (gateway: StripeGateway, reversalId: string, by: PayoutBy): Promise<SendResult> => sendReversal(gateway, reversalId, { resumed: true, by });

/** False when Stripe's answer about one of them isn't clear yet. */
export async function resumeReversals(gateway: StripeGateway, a: { refundId?: string; chargebackId?: string; subOrderId?: string }, by: PayoutBy): Promise<boolean> {
  let clear = true;
  for (const r of await strandedReversals(a)) if ((await resumeReversal(gateway, r.id, by)) === "waiting") clear = false;
  return clear;
}

const load = (id: string) =>
  db.marketTransferReversal.findUniqueOrThrow({ where: { id }, include: { refund: { select: { status: true } }, chargeback: { select: { stripeStatus: true } }, transfer: { select: { stripeTransferId: true, simulated: true, sellerId: true, subOrderId: true, subOrder: { select: { orderId: true } } } } } });
type Saved = Awaited<ReturnType<typeof load>>;

async function sendReversal(gateway: StripeGateway, reversalId: string, a: { resumed: boolean; by: PayoutBy }): Promise<SendResult> {
  const r = await load(reversalId);
  if (r.status !== "PENDING") return r.status === "SENT" ? "sent" : "failed";
  assertSameMode(gateway, r.transfer.simulated);
  const transferId = r.transfer.stripeTransferId;
  if (!transferId) throw new Error("a sent transfer has no Stripe id");
  // The buyer never got this refund, or the dispute was won, so nothing more is taken from the seller for it. What Stripe already took is still recorded.
  const won = r.chargeback !== null && ["won", "dropped"].includes(stageOf(r.chargeback.stripeStatus));
  const canceled = won || r.refund?.status === "FAILED";
  let info: TransferReversalInfo | null = null;
  if (a.resumed || canceled) {
    try {
      info = await findInPages((startingAfter) => gateway.listTransferReversals({ transferId, limit: 100, startingAfter }), (x) => x.metadata.marketReversalId === r.id);
    } catch (err) {
      console.error("[market] couldn't look up a reversal:", r.id, errorKind(err));
      return "waiting";
    }
  }
  if (!info && canceled) {
    // Another run may be asking Stripe for it at this very moment.
    if (Date.now() - r.createdAt.getTime() < STALE_MS) return "waiting";
    await markFailed(r, won ? "It wasn't taken back, because we won the dispute." : "It wasn't taken back, because the refund didn't reach the buyer.", a.by, { alert: false });
    return "failed";
  }
  try {
    info ??= await gateway.createTransferReversal({ transferId, amountCents: r.amountCents, metadata: { marketReversalId: r.id, ...(r.chargebackId ? { marketChargebackId: r.chargebackId } : { marketRefundId: r.refundId ?? "" }) }, idempotencyKey: idempotencyKeyFor("reversal", r.id) });
  } catch (err) {
    console.error("[market] transfer not taken back:", r.id, errorKind(err));
    if (!isRefusal(err)) return "waiting";
    await markFailed(r, refusalText(err), a.by);
    return "failed";
  }
  if (info.transferId !== transferId || info.amountCents <= 0 || info.amountCents > r.amountCents) {
    console.error("[market] Stripe's reversal doesn't match ours:", r.id);
    return "waiting";
  }
  await markSent(r, info, a.by);
  return "sent";
}

const facts = (r: Saved) => ({ orderId: r.transfer.subOrder.orderId, subOrderId: r.transfer.subOrderId, sellerId: r.transfer.sellerId, transferId: r.transferId, refundId: r.refundId, ...(r.chargebackId ? { chargebackId: r.chargebackId } : {}), simulated: r.transfer.simulated });

async function markSent(r: Saved, info: TransferReversalInfo, by: PayoutBy): Promise<void> {
  const f = facts(r);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, f.orderId);
    // Stripe can take back less than we asked. The ledger follows what it did.
    const { count } = await tx.marketTransferReversal.updateMany({ where: { id: r.id, status: { not: "SENT" } }, data: { status: "SENT", stripeReversalId: info.id, amountCents: info.amountCents, failure: null } });
    if (count === 0) return;
    await tx.marketTransfer.update({ where: { id: r.transferId }, data: { reversedCents: { increment: info.amountCents } } });
    await postJournal({ journalId: "reversal:" + r.id, simulated: f.simulated, entries: reversalEntries({ ...f, cents: info.amountCents, stripeReversalId: info.id }) }, { tx, actor: actorOf(by) });
    await marketAuditTx(tx, "market.reversal.sent", { ...audited(by), resource: "MarketTransferReversal", resourceId: r.id, metadata: { ...f, amountCents: info.amountCents, askedCents: r.amountCents, stripeReversalId: info.id } });
    if (info.amountCents < r.amountCents) await alertShort(tx, r);
  }, TX_OPTIONS);
}

async function markFailed(r: Saved, failure: string, by: PayoutBy, opts = { alert: true }): Promise<void> {
  const f = facts(r);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, f.orderId);
    const { count } = await tx.marketTransferReversal.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: "FAILED", failure } });
    if (count === 0) return;
    await marketAuditTx(tx, "market.reversal.failed", { ...audited(by), resource: "MarketTransferReversal", resourceId: r.id, metadata: { ...f, amountCents: r.amountCents, failure } });
    if (opts.alert) await alertShort(tx, r);
  }, TX_OPTIONS);
}

const alertShort = (tx: Prisma.TransactionClient, r: Saved) =>
  alertAdmins(tx, r.transfer.subOrder.orderId, "A seller owes us money", (r.chargebackId ? "The buyer's bank took a payment back" : "The buyer got their refund") + ", but we couldn't take all of it back from the seller's Stripe account. It comes out of the seller's next payout.");
