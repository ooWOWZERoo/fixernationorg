// Sending a refund again after the bank sent the first one back. The first one stays in the
// ledger and in the running totals, because the seller was already charged for it. So the next
// try only moves the buyer's money: it's never counted twice, and the seller never pays twice.
// refund.ts uses this file, so it can't import from there.
import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import type { StripeGateway } from "./gateway";
import type { JournalEntryInput } from "./ledger-core";
import { findInPages } from "./transfers";

type Tx = Prisma.TransactionClient;

const PREFIX = "again:";
export const againNonce = (firstId: string): string => PREFIX + firstId + ":" + randomUUID();
/** The refund this one sends again, or null when it's an ordinary refund. */
export const firstIdOf = (nonce: string): string | null => (nonce.startsWith(PREFIX) ? nonce.split(":")[1] : null);

/** A refund that came back and every try after it, oldest first. */
export const triesOf = (tx: Tx, firstId: string) => tx.marketRefund.findMany({ where: { OR: [{ id: firstId }, { nonce: { startsWith: PREFIX + firstId + ":" } }] }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

export const isBooked = async (tx: Tx, refundId: string): Promise<boolean> => (await tx.marketLedgerEntry.findFirst({ where: { journalId: "refund:" + refundId }, select: { id: true } })) !== null;

/** What the seller has already covered through one refund: their reserve, and what was taken back from them. */
export async function coveredBy(tx: Tx, refundId: string, subOrderId: string): Promise<number> {
  const reserve = await tx.marketLedgerEntry.aggregate({ where: { subOrderId, account: "SELLER_RESERVE", journalId: { endsWith: ":used:refund:" + refundId } }, _sum: { amountCents: true } });
  const back = await tx.marketTransferReversal.aggregate({ where: { refundId, status: "SENT", transfer: { subOrderId } }, _sum: { amountCents: true } });
  return (reserve._sum.amountCents ?? 0) + (back._sum.amountCents ?? 0);
}

export interface Before {
  /** Covered by the seller, or taken over by us as the card fee, on the other tries. */
  coveredCents: number;
  /** We already carry the card fee, so it can't be waived again. */
  feeWaived: boolean;
}

/** What the other tries of this refund already settled for one part. Nothing for an ordinary refund. A case's refund is always about one part, so the whole waiver belongs to it. */
export async function settledBefore(tx: Tx, r: { id: string | null; nonce: string }, subOrderId: string): Promise<Before> {
  const firstId = firstIdOf(r.nonce);
  const others = firstId === null ? [] : (await triesOf(tx, firstId)).filter((t) => t.id !== r.id);
  let coveredCents = 0;
  for (const t of others) coveredCents += (t.waivedCents ?? 0) + (await coveredBy(tx, t.id, subOrderId));
  return { coveredCents, feeWaived: others.some((t) => t.waivedCents !== null) };
}

/** refund:<id> for a refund that's sent again. The money that came back to us goes out once more, and nobody's share changes. */
export async function againEntries(tx: Tx, r: { id: string; nonce: string; orderId: string; amountCents: number }, stripeRefundId: string): Promise<JournalEntryInput[]> {
  const others = (await triesOf(tx, firstIdOf(r.nonce)!)).filter((t) => t.id !== r.id);
  const sums = await tx.marketLedgerEntry.groupBy({ by: ["stripeRef"], where: { account: "REFUND_CLEARING", journalId: { in: others.map((t) => "refund:" + t.id) } }, _sum: { amountCents: true } });
  // Each try after the first already put back the one before it, so one is left.
  const cameBack = sums.find((s) => (s._sum.amountCents ?? 0) < 0);
  if (!cameBack) throw new Error("a refund sent again has no earlier one in the ledger");
  const entry = { account: "REFUND_CLEARING" as const, type: "REFUND" as const, orderId: r.orderId };
  return [
    { ...entry, amountCents: -r.amountCents, stripeRef: stripeRefundId },
    { ...entry, amountCents: r.amountCents, stripeRef: cameBack.stripeRef, memo: "Came back from the buyer's bank" },
  ];
}

/**
 * Whether Stripe shows the buyer may have this money already: another try that didn't fail after
 * all, or a refund somebody made in the Stripe Dashboard. Throws when Stripe can't be asked.
 */
export async function buyerMayHaveIt(tx: Tx, gateway: StripeGateway, a: { firstId: string; exceptId: string | null; paymentId: string; paymentIntentId: string }): Promise<boolean> {
  const ours = await tx.marketRefund.findMany({ where: { paymentId: a.paymentId }, select: { id: true, stripeRefundId: true, nonce: true } });
  const found = await findInPages((startingAfter) => gateway.listRefunds({ paymentIntentId: a.paymentIntentId, limit: 100, startingAfter }), (x) => {
    if (x.status === "failed" || x.status === "canceled") return false;
    const mine = ours.find((r) => r.stripeRefundId === x.id || r.id === x.metadata.marketRefundId);
    return !mine || (mine.id !== a.exceptId && (mine.id === a.firstId || firstIdOf(mine.nonce) === a.firstId));
  });
  return found !== null;
}
