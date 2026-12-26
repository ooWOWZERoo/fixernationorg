// What taking over the card fee gives back to the seller when a refund is sent again. Buyer protection may have covered
// part of that fee already, or the seller may have paid it out of another order's payout. Neither is given twice.
import type { Prisma } from "@prisma/client";
import { decisionNonceOf } from "./refund-pieces";
import { owedOn } from "./transfers";

type Tx = Prisma.TransactionClient;

export interface WaiverSplit {
  /** Already ours as a buyer protection cost. It becomes a card fee cost, and the seller gets nothing for it. */
  protectionCents: number;
  /** Goes to the seller. */
  creditCents: number;
  /** What the seller would be given that could never be paid out, because this part is refunded or canceled and they don't owe it any more. */
  tooMuchCents: number;
}

/** What buyer protection carries for the case behind this refund. A card fee is only waived once, so no earlier waiver took anything over from it. */
async function protectionLeft(tx: Tx, r: { nonce: string }, subOrderId: string): Promise<number> {
  const refundNonce = decisionNonceOf(r.nonce);
  if (refundNonce === null) return 0;
  const decision = await tx.marketCaseDecision.findFirst({ where: { refundNonce }, select: { caseId: true } });
  if (!decision) return 0;
  const covered = "case:" + decision.caseId + ":protection";
  const { _sum } = await tx.marketLedgerEntry.aggregate({
    where: { subOrderId, account: "PROTECTION_EXPENSE", OR: [{ journalId: covered }, { journalId: { startsWith: covered + ":" } }] }, _sum: { amountCents: true },
  });
  return Math.max(0, _sum.amountCents ?? 0);
}

/** Only for a refund that's sent again. `nonce` can be the one of any of its tries. Call lockOrder() first when it matters. What's being taken back from the seller right now doesn't count as owed. */
export async function splitWaiver(tx: Tx, r: { nonce: string }, subOrderId: string, feeCents: number): Promise<WaiverSplit> {
  if (feeCents <= 0) return { protectionCents: 0, creditCents: 0, tooMuchCents: 0 };
  const protectionCents = Math.min(feeCents, await protectionLeft(tx, r, subOrderId));
  const wanted = feeCents - protectionCents;
  const { status } = await tx.marketSubOrder.findUniqueOrThrow({ where: { id: subOrderId }, select: { status: true } });
  if (status !== "REFUNDED" && status !== "CANCELED") return { protectionCents, creditCents: wanted, tooMuchCents: 0 };
  const pending = await tx.marketTransferReversal.aggregate({ where: { status: "PENDING", transfer: { subOrderId } }, _sum: { amountCents: true } });
  const debtCents = 0 - (await owedOn(tx, subOrderId)) - (pending._sum.amountCents ?? 0);
  const creditCents = Math.min(wanted, Math.max(0, debtCents));
  return { protectionCents, creditCents, tooMuchCents: wanted - creditCents };
}
