// Takes money back from a seller after a refund. Works like a transfer: saved first, then
// asked for, then put in the ledger, and looked up by our own id if a run was cut off.
// What Stripe can't take back stays owed, and comes out of the seller's next payout (R9).
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { idempotencyKeyFor } from "./gateway/guards";
import type { StripeGateway, TransferReversalInfo } from "./gateway/types";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { planReversals, reversalEntries } from "./refund-core";
import { TX_OPTIONS, actorOf, assertSameMode, audited, findInPages, newId, owedOn, resumeTransfers, type PayoutBy, type SendResult } from "./transfers";

export interface TakeBack {
  refundId: string;
  orderId: string;
  subOrderId: string;
  /** What this refund took from the seller, after any waiver. */
  refundCents: number;
}

/** Plans and sends the reversals for one part of a refund. False when Stripe's answer isn't clear yet. */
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
    if (await tx.marketTransferReversal.findFirst({ where: { refundId: a.refundId, transfer: { subOrderId: a.subOrderId } }, select: { id: true } })) return [];
    const transfers = await tx.marketTransfer.findMany({
      where: { subOrderId: a.subOrderId, status: "SENT" }, orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      select: { id: true, sellerId: true, amountCents: true, reversedCents: true, simulated: true, reversals: { where: { status: "PENDING" }, select: { amountCents: true } } },
    });
    const pending = (t: (typeof transfers)[number]) => t.reversals.reduce((n, r) => n + r.amountCents, 0);
    const debtCents = 0 - (await owedOn(tx, a.subOrderId)) - transfers.reduce((n, t) => n + pending(t), 0);
    const pieces = planReversals({ refundCents: a.refundCents, debtCents, transfers: transfers.map((t) => ({ id: t.id, leftCents: t.amountCents - t.reversedCents - pending(t) })) });
    const ids: string[] = [];
    for (const p of pieces) {
      const id = newId("mtv_");
      await tx.marketTransferReversal.create({ data: { id, transferId: p.transferId, refundId: a.refundId, amountCents: p.cents } });
      await marketAuditTx(tx, "market.reversal.planned", { ...audited(by), resource: "MarketTransferReversal", resourceId: id, metadata: { ...a, transferId: p.transferId, amountCents: p.cents, simulated: transfers[0].simulated } });
      ids.push(id);
    }
    return ids;
  }, TX_OPTIONS);
}

const load = (id: string) =>
  db.marketTransferReversal.findUniqueOrThrow({ where: { id }, include: { transfer: { select: { stripeTransferId: true, simulated: true, sellerId: true, subOrderId: true, subOrder: { select: { orderId: true } } } } } });
type Saved = Awaited<ReturnType<typeof load>>;

async function sendReversal(gateway: StripeGateway, reversalId: string, a: { resumed: boolean; by: PayoutBy }): Promise<SendResult> {
  const r = await load(reversalId);
  if (r.status !== "PENDING") return r.status === "SENT" ? "sent" : "failed";
  assertSameMode(gateway, r.transfer.simulated);
  const transferId = r.transfer.stripeTransferId;
  if (!transferId) throw new Error("a sent transfer has no Stripe id");
  let info: TransferReversalInfo | null = null;
  if (a.resumed) {
    try {
      info = await findInPages((startingAfter) => gateway.listTransferReversals({ transferId, limit: 100, startingAfter }), (x) => x.metadata.marketReversalId === r.id);
    } catch (err) {
      console.error("[market] couldn't look up a reversal:", r.id, errorKind(err));
      return "waiting";
    }
  }
  try {
    info ??= await gateway.createTransferReversal({ transferId, amountCents: r.amountCents, metadata: { marketReversalId: r.id, marketRefundId: r.refundId ?? "" }, idempotencyKey: idempotencyKeyFor("reversal", r.id) });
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

const facts = (r: Saved) => ({ orderId: r.transfer.subOrder.orderId, subOrderId: r.transfer.subOrderId, sellerId: r.transfer.sellerId, transferId: r.transferId, refundId: r.refundId, simulated: r.transfer.simulated });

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
    if (info.amountCents < r.amountCents) await alertShort(tx, f.orderId);
  }, TX_OPTIONS);
}

async function markFailed(r: Saved, failure: string, by: PayoutBy): Promise<void> {
  const f = facts(r);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, f.orderId);
    const { count } = await tx.marketTransferReversal.updateMany({ where: { id: r.id, status: "PENDING" }, data: { status: "FAILED", failure } });
    if (count === 0) return;
    await marketAuditTx(tx, "market.reversal.failed", { ...audited(by), resource: "MarketTransferReversal", resourceId: r.id, metadata: { ...f, amountCents: r.amountCents, failure } });
    await alertShort(tx, f.orderId);
  }, TX_OPTIONS);
}

const alertShort = (tx: Parameters<typeof alertAdmins>[0], orderId: string) =>
  alertAdmins(tx, orderId, "A seller owes us money", "The buyer got their refund, but we couldn't take all of it back from the seller's Stripe account. It comes out of the seller's next payout.");
