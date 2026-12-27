// Sends sellers their money. A transfer is saved before Stripe is asked for it, and
// put in the ledger after Stripe says yes. If the site dies in between, the saved row
// says what to look for: Stripe forgets idempotency keys after a day, so an unfinished
// transfer is always looked up by our own id before it's asked for again.
import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind, isRefusal, refusalText } from "./connect-errors";
import { MarketError, MarketRuleError } from "./errors";
import { idempotencyKeyFor } from "./gateway/guards";
import type { StripeGateway, TransferInfo } from "./gateway/types";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { PAUSED_FAILURE, arePayoutsPaused } from "./payout-pause";
import { netDebts, offsetEntries, payableNow, sellerCanBePaid, splitTransfer, type Debt } from "./payout-core";
import { holdReserve } from "./reserve";

type Tx = Prisma.TransactionClient;
export type PayoutBy = AuditBy | "system";

export const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;
/** An unfinished transfer or reversal this old has no request still running for it. */
export const STALE_MS = 10 * 60_000;

export const audited = (by: PayoutBy) => (by === "system" ? { actor: "system" as const } : by);
export const actorOf = (by: PayoutBy) => (by === "system" ? "system" as const : by.actor);
export const newId = (prefix: string): string => prefix + randomBytes(14).toString("hex");

export function assertSameMode(gateway: StripeGateway, simulated: boolean): void {
  if (simulated !== (gateway.kind === "simulated")) throw new MarketRuleError("wrong_stripe_mode", "This order was made in a different Stripe mode from the one that's on now, so its money can't be moved.");
}

/** Reads every page until one matches. Throws when there's too much to be sure. */
export async function findInPages<T extends { id: string }>(read: (startingAfter?: string) => Promise<{ data: T[]; hasMore: boolean }>, match: (row: T) => boolean): Promise<T | null> {
  let after: string | undefined;
  for (let i = 0; i < 50; i++) {
    const page = await read(after);
    const found = page.data.find(match);
    if (found) return found;
    if (!page.hasMore || page.data.length === 0) return null;
    after = page.data[page.data.length - 1].id;
  }
  throw new Error("too many Stripe records to look through");
}

/** Minus the sum of SELLER_PAYABLE. Below zero, the seller owes us. */
export async function owedOn(client: Pick<Tx, "marketLedgerEntry">, subOrderId: string): Promise<number> {
  const { _sum } = await client.marketLedgerEntry.aggregate({ where: { subOrderId, account: "SELLER_PAYABLE" }, _sum: { amountCents: true } });
  return 0 - (_sum.amountCents ?? 0);
}

export type PayoutBlock = "payouts_paused" | "wrong_status" | "not_yet" | "held" | "seller_not_active" | "seller_not_ready" | "fee_pending" | "refund_in_progress";

/** Why this part can't be paid right now, or null. Always asked again under the order's lock. */
async function payoutBlock(tx: Tx, subOrderId: string, now: Date): Promise<PayoutBlock | null> {
  if (await arePayoutsPaused(tx)) return "payouts_paused";
  const s = await tx.marketSubOrder.findUniqueOrThrow({
    where: { id: subOrderId },
    select: {
      status: true, payoutEligibleAt: true,
      seller: { select: { status: true, suspendedAt: true, stripeAccountId: true, stripeTransfersActive: true } },
      holds: { where: { releasedAt: null }, select: { id: true }, take: 1 },
      order: { select: { payments: { where: { status: "PAID", processingFeeCents: null }, select: { id: true } }, refunds: { where: { settledAt: null }, select: { id: true } } } },
    },
  });
  if (s.status !== "DELIVERED" && s.status !== "COMPLETED") return "wrong_status";
  if (s.payoutEligibleAt === null || s.payoutEligibleAt > now) return "not_yet";
  if (s.holds.length > 0) return "held";
  if (!sellerCanBePaid(s.seller)) return "seller_not_active";
  if (!s.seller.stripeTransfersActive || !s.seller.stripeAccountId) return "seller_not_ready";
  if (s.order.payments.length > 0) return "fee_pending";
  return s.order.refunds.length > 0 ? "refund_in_progress" : null;
}

/** What this seller owes on other orders, oldest first, without what's being taken back right now. A part under review waits: nobody has decided yet whether the seller owes it. */
export function sellerDebts(client: Pick<Tx, "$queryRaw">, a: { sellerId: string; simulated: boolean }): Promise<Debt[]> {
  return client.$queryRaw<Debt[]>`
    SELECT d.* FROM (
      SELECT s."id" AS "subOrderId", s."orderId",
        (SUM(e."amountCents") - COALESCE((
          SELECT SUM(r."amountCents") FROM "MarketTransferReversal" r JOIN "MarketTransfer" t ON t."id" = r."transferId"
          WHERE t."subOrderId" = s."id" AND r."status" = 'PENDING'), 0))::int AS "cents",
        s."createdAt"
      FROM "MarketLedgerEntry" e
      JOIN "MarketSubOrder" s ON s."id" = e."subOrderId"
      JOIN "MarketOrder" o ON o."id" = s."orderId"
      WHERE e."account" = 'SELLER_PAYABLE' AND e."sellerId" = ${a.sellerId} AND o."simulated" = ${a.simulated}
        AND NOT EXISTS (SELECT 1 FROM "MarketRefund" f WHERE f."orderId" = s."orderId" AND f."settledAt" IS NULL)
        AND NOT EXISTS (SELECT 1 FROM "MarketPayoutHold" h WHERE h."subOrderId" = s."id" AND h."reason" = 'SELLER_REVIEW' AND h."releasedAt" IS NULL)
      GROUP BY s."id"
    ) d WHERE d."cents" > 0 ORDER BY d."createdAt", d."subOrderId"`;
}

export interface PayoutPlan {
  block: PayoutBlock | null;
  transferIds: string[];
  offsetCents: number;
}

/**
 * Decides what to pay for one part and saves it: a new seller's reserve first, then debts
 * on other orders, then the transfers. Money that's already on its way counts as paid, so two sweeps at
 * once can't both send it.
 */
export async function planPayout(a: { subOrderId: string; now: Date; by: PayoutBy }): Promise<PayoutPlan> {
  return db.$transaction(async (tx) => {
    const sub = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: a.subOrderId }, select: { orderId: true, sellerId: true, order: { select: { simulated: true } } } });
    const who = { sellerId: sub.sellerId, simulated: sub.order.simulated };
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-seller:" + sub.sellerId}))`;
    // Every order this can touch, always in the same order, so two payouts can't lock each other out.
    const orderIds = new Set([sub.orderId, ...(await sellerDebts(tx, who)).map((d) => d.orderId)]);
    for (const id of [...orderIds].sort()) await lockOrder(tx, id);

    const block = await payoutBlock(tx, a.subOrderId, a.now);
    if (block) return { block, transferIds: [], offsetCents: 0 };
    const inFlight = await tx.marketTransfer.aggregate({ where: { subOrderId: a.subOrderId, status: "PENDING" }, _sum: { amountCents: true } });
    const money = { owedCents: await owedOn(tx, a.subOrderId), inFlightCents: inFlight._sum.amountCents ?? 0 };
    const beforeReserve = payableNow({ ...money, heldBackCents: 0 });
    const heldBackCents = beforeReserve > 0 ? await holdReserve(tx, { subOrderId: a.subOrderId, payableCents: beforeReserve, by: a.by }) : 0;
    const payable = payableNow({ ...money, heldBackCents });
    if (payable === 0) return { block: null, transferIds: [], offsetCents: 0 };

    // One that turned up since the locks were taken waits for the next payout.
    const debts = (await sellerDebts(tx, who)).filter((d) => orderIds.has(d.orderId));
    const { offsets, leftCents } = netDebts(payable, debts);
    for (const to of offsets) {
      const id = newId("");
      await postJournal({ journalId: "offset:" + id, simulated: who.simulated, entries: offsetEntries({ sellerId: sub.sellerId, from: { orderId: sub.orderId, subOrderId: a.subOrderId }, to }) }, { tx, actor: actorOf(a.by) });
      await marketAuditTx(tx, "market.payout.debt_netted", {
        ...audited(a.by), resource: "MarketSubOrder", resourceId: to.subOrderId,
        metadata: { orderId: to.orderId, fromSubOrderId: a.subOrderId, sellerId: sub.sellerId, amountCents: to.cents, simulated: who.simulated },
      });
    }
    const transferIds = leftCents > 0 ? await saveTransfers(tx, { ...a, ...who, orderId: sub.orderId, cents: leftCents }) : [];
    return { block: null, transferIds, offsetCents: payable - leftCents };
  }, TX_OPTIONS);
}

async function saveTransfers(tx: Tx, a: { subOrderId: string; sellerId: string; orderId: string; simulated: boolean; cents: number; by: PayoutBy }): Promise<string[]> {
  const { stripeAccountId } = await tx.seller.findUniqueOrThrow({ where: { id: a.sellerId }, select: { stripeAccountId: true } });
  const payments = await tx.marketPayment.findMany({ where: { orderId: a.orderId, status: "PAID", stripeChargeId: { not: null } }, orderBy: [{ paidAt: "asc" }, { id: "asc" }], select: { id: true, totalCents: true, refundedCents: true, stripeChargeId: true } });
  if (!stripeAccountId || payments.length === 0) throw new MarketError("payout_not_possible", "This order has no charge or no seller account to pay.");
  const rooms = [];
  for (const p of payments) {
    const used = await tx.marketTransfer.aggregate({ where: { paymentId: p.id, usesSourceCharge: true, status: { not: "FAILED" } }, _sum: { amountCents: true } });
    const disputed = await tx.marketChargeback.aggregate({ where: { stripeChargeId: p.stripeChargeId! }, _sum: { withdrawnCents: true, reinstatedCents: true } });
    const takenCents = (disputed._sum.withdrawnCents ?? 0) - (disputed._sum.reinstatedCents ?? 0);
    // Money the buyer got back, from us or from their bank, isn't on the charge any more. Anything that doesn't fit is still sent, just not from the charge.
    rooms.push({ paymentId: p.id, leftCents: p.totalCents - p.refundedCents - Math.max(0, takenCents) - (used._sum.amountCents ?? 0) });
  }
  const ids: string[] = [];
  for (const piece of splitTransfer(a.cents, rooms)) {
    const id = newId("mtr_");
    await tx.marketTransfer.create({
      data: {
        id, subOrderId: a.subOrderId, sellerId: a.sellerId, paymentId: piece.paymentId, amountCents: piece.cents, usesSourceCharge: piece.usesSourceCharge,
        destinationAccountId: stripeAccountId, idempotencyKey: idempotencyKeyFor("transfer", id), simulated: a.simulated,
      },
    });
    await marketAuditTx(tx, "market.transfer.planned", {
      ...audited(a.by), resource: "MarketTransfer", resourceId: id,
      metadata: { orderId: a.orderId, subOrderId: a.subOrderId, sellerId: a.sellerId, amountCents: piece.cents, usesSourceCharge: piece.usesSourceCharge, simulated: a.simulated },
    });
    ids.push(id);
  }
  return ids;
}

export type SendResult = "sent" | "failed" | "waiting";

const loadTransfer = (id: string) =>
  db.marketTransfer.findUniqueOrThrow({ where: { id }, include: { payment: { select: { stripeChargeId: true } }, subOrder: { select: { orderId: true, order: { select: { transferGroup: true } } } } } });
type SavedTransfer = Awaited<ReturnType<typeof loadTransfer>>;

/**
 * Asks Stripe for a saved transfer. `resumed` is for one that an earlier run didn't
 * finish: Stripe is asked whether it already has it first. "waiting" means the
 * answer isn't clear yet, or payouts were just paused, and the next sweep looks again.
 */
export async function sendTransfer(gateway: StripeGateway, transferId: string, a: { resumed: boolean; now: Date; by: PayoutBy }): Promise<SendResult> {
  const t = await loadTransfer(transferId);
  if (t.status !== "PENDING") return t.status === "SENT" ? "sent" : "failed";
  assertSameMode(gateway, t.simulated);
  let info: TransferInfo | null = null;
  try {
    if (a.resumed) {
      const { transferGroup } = t.subOrder.order;
      info = await findInPages((startingAfter) => gateway.listTransfers({ transferGroup, limit: 100, startingAfter }), (x) => x.metadata.marketTransferId === t.id);
      if (!info) {
        const next = await stillDue(t, a);
        if (next !== "send") return next;
      }
    }
  } catch (err) {
    console.error("[market] couldn't look up a transfer:", t.id, errorKind(err));
    return "waiting";
  }
  if (!info && !a.resumed && (await arePayoutsPaused())) {
    // Somebody pressed pause after this one was planned. Another run may have asked Stripe for it
    // already, so it stays open. A later run looks it up before it's sent or given up on.
    return "waiting";
  }
  if (!info) {
    try {
      info = await gateway.createTransfer({
        amountCents: t.amountCents, destinationAccountId: t.destinationAccountId, sourceTransactionId: t.usesSourceCharge ? t.payment.stripeChargeId : null,
        transferGroup: t.subOrder.order.transferGroup, metadata: { marketTransferId: t.id, marketSubOrderId: t.subOrderId, marketOrderId: t.subOrder.orderId }, idempotencyKey: t.idempotencyKey,
      });
    } catch (err) {
      console.error("[market] transfer not sent:", t.id, errorKind(err));
      if (!isRefusal(err)) return "waiting";
      await markFailed(t, refusalText(err), a.by);
      return "failed";
    }
  }
  if (info.amountCents !== t.amountCents || info.destinationAccountId !== t.destinationAccountId) {
    // Nobody should guess what happened here. It stays unfinished, so nothing more is sent for this part.
    console.error("[market] Stripe's transfer doesn't match ours:", t.id);
    return "waiting";
  }
  await markSent(t, info.id, a.by);
  return "sent";
}

/** An unfinished transfer Stripe never got. Things may have changed since it was saved. */
async function stillDue(t: SavedTransfer, a: { now: Date; by: PayoutBy }): Promise<"send" | "waiting" | "failed"> {
  let paused = false;
  const ok = await db.$transaction(async (tx) => {
    await lockOrder(tx, t.subOrder.orderId);
    const block = await payoutBlock(tx, t.subOrderId, a.now);
    paused = block === "payouts_paused";
    if (block) return false;
    const others = await tx.marketTransfer.aggregate({ where: { subOrderId: t.subOrderId, status: "PENDING", id: { not: t.id } }, _sum: { amountCents: true } });
    return payableNow({ owedCents: await owedOn(tx, t.subOrderId), inFlightCents: others._sum.amountCents ?? 0, heldBackCents: 0 }) >= t.amountCents;
  }, TX_OPTIONS);
  if (ok) return "send";
  // Another run may be asking Stripe for it at this very moment.
  if (Date.now() - t.createdAt.getTime() < STALE_MS) return "waiting";
  await markFailed(t, paused ? PAUSED_FAILURE : "It wasn't sent, because the order changed before it went out.", a.by, { alert: !paused });
  return "failed";
}

async function markSent(t: SavedTransfer, stripeTransferId: string, by: PayoutBy): Promise<void> {
  const { orderId } = t.subOrder;
  await db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const { count } = await tx.marketTransfer.updateMany({ where: { id: t.id, status: { not: "SENT" } }, data: { status: "SENT", stripeTransferId, sentAt: new Date(), failure: null } });
    if (count === 0) return;
    const shared = { type: "TRANSFER" as const, orderId, subOrderId: t.subOrderId, sellerId: t.sellerId };
    await postJournal({
      journalId: "transfer:" + t.id, simulated: t.simulated,
      entries: [{ ...shared, account: "SELLER_PAYABLE", amountCents: t.amountCents }, { ...shared, account: "PAYOUT_CLEARING", amountCents: -t.amountCents, stripeRef: stripeTransferId }],
    }, { tx, actor: actorOf(by) });
    await marketAuditTx(tx, "market.transfer.sent", {
      ...audited(by), resource: "MarketTransfer", resourceId: t.id,
      metadata: { orderId, subOrderId: t.subOrderId, sellerId: t.sellerId, amountCents: t.amountCents, stripeTransferId, usesSourceCharge: t.usesSourceCharge, simulated: t.simulated },
    });
  }, TX_OPTIONS);
}

async function markFailed(t: SavedTransfer, failure: string, by: PayoutBy, opts = { alert: true }): Promise<void> {
  const { orderId } = t.subOrder;
  await db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const { count } = await tx.marketTransfer.updateMany({ where: { id: t.id, status: "PENDING" }, data: { status: "FAILED", failure } });
    if (count === 0) return;
    await marketAuditTx(tx, "market.transfer.failed", {
      ...audited(by), resource: "MarketTransfer", resourceId: t.id,
      metadata: { orderId, subOrderId: t.subOrderId, sellerId: t.sellerId, amountCents: t.amountCents, failure, simulated: t.simulated },
    });
    if (!opts.alert) return;
    // Once per order part. The Payouts page keeps showing it for as long as it's a problem.
    const earlier = await tx.marketTransfer.count({ where: { subOrderId: t.subOrderId, status: "FAILED", id: { not: t.id } } });
    if (earlier === 0) await alertAdmins(tx, orderId, "A seller payout didn't go through", failure + " It will be tried again with the next payouts, or you can retry it on the Payouts page.");
  }, TX_OPTIONS);
}

/** Finishes what earlier runs left open on these parts. False when some still aren't clear. */
export async function resumeTransfers(gateway: StripeGateway, a: { subOrderIds: string[]; now: Date; by: PayoutBy }): Promise<boolean> {
  const open = await db.marketTransfer.findMany({ where: { subOrderId: { in: a.subOrderIds }, status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  let clear = true;
  for (const t of open) if ((await sendTransfer(gateway, t.id, { resumed: true, now: a.now, by: a.by })) === "waiting") clear = false;
  return clear;
}
