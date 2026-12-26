// Whether an order can be refunded while the buyer's bank is involved. refund.ts, the cases and
// their pages all ask here. It reads and never writes.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { Check } from "./case-decision-core";
import { CLOSED_STATUSES, canceledPartJournal, isInquiry, stageOf } from "./chargeback-core";

export interface OpenChargeback {
  /** The bank only asked a question. No money has been taken, and a full refund can end it. */
  inquiry: boolean;
  /** The bank decided for the buyer and kept the money. */
  lost: boolean;
}

/**
 * The chargeback that stands in the way of a refund on this order, or null. The worst one counts.
 * An inquiry is only an inquiry while Stripe says the charge can be refunded. A dispute we have
 * a hold for but no record of could be anything, so it counts as a real one.
 */
export async function findOpenChargeback(tx: Pick<Prisma.TransactionClient, "marketChargeback" | "marketPayoutHold">, orderId: string): Promise<OpenChargeback | null> {
  const [rows, holds] = await Promise.all([
    tx.marketChargeback.findMany({ where: { orderId }, select: { stripeDisputeId: true, stripeStatus: true, refundable: true, lostAt: true, lateWinAt: true } }),
    tx.marketPayoutHold.findMany({ where: { subOrder: { orderId }, reason: "CHARGEBACK", releasedAt: null }, select: { refId: true } }),
  ]);
  const known = new Set(rows.map((r) => r.stripeDisputeId));
  const found: OpenChargeback[] = holds.filter((h) => !known.has(h.refId)).map(() => ({ inquiry: false, lost: false }));
  for (const r of rows) {
    const stage = stageOf(r.stripeStatus);
    // Won after a loss, but the money isn't back yet, so the loss still stands.
    if (stage === "lost" || (r.lostAt && !r.lateWinAt)) found.push({ inquiry: false, lost: true });
    else if (stage !== "won" && stage !== "dropped") found.push({ inquiry: isInquiry(r.stripeStatus) && r.refundable, lost: false });
  }
  return found.find((f) => !f.inquiry && !f.lost) ?? found.find((f) => f.lost) ?? found[0] ?? null;
}

/** A dispute on this order was lost after a part of it had been canceled, so what the seller earned there is already taken back (see canceledPartEntries). */
export async function lostWhileCanceled(tx: Pick<Prisma.TransactionClient, "marketChargeback" | "marketLedgerEntry">, orderId: string): Promise<boolean> {
  for (const c of await tx.marketChargeback.findMany({ where: { orderId, lostAt: { not: null }, lateWinAt: null }, select: { id: true } })) {
    if (await tx.marketLedgerEntry.findFirst({ where: { orderId, journalId: { startsWith: canceledPartJournal(c.id) } }, select: { id: true } })) return true;
  }
  return false;
}

/** Refunding a payment the bank is already taking back would pay the buyer twice. `isFull` means everything left of the payment. */
export function chargebackRefusal(open: OpenChargeback | null, isFull: boolean): Check {
  if (!open || (open.inquiry && isFull)) return { ok: true };
  if (open.inquiry) return { ok: false, code: "inquiry_open", message: "The buyer's bank has asked about this payment. Until that's closed, only a full refund of the whole order is possible." };
  if (open.lost) return { ok: false, code: "chargeback_lost", message: "The buyer already got money back for this payment from their bank after a dispute, so it can't be refunded." };
  return { ok: false, code: "chargeback_open", message: "The buyer has disputed this payment with their bank, and the bank decides who gets the money. A refund now could pay the buyer twice, so it isn't possible while the dispute is open." };
}

/** For the buyer's order page. It's the only thing about a dispute that a buyer is told. */
export const isWithBank = async (orderId: string): Promise<boolean> => (await db.marketChargeback.count({ where: { orderId, stripeStatus: { notIn: CLOSED_STATUSES } } })) > 0;
