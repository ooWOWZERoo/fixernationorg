// Whether a case can be refunded while the buyer's bank is involved.
import type { Prisma } from "@prisma/client";
import type { Check } from "./case-decision-core";
import { openDispute } from "./refund";

export interface OpenChargeback {
  /** The bank only asked a question. No money has been taken, and a full refund can end it. */
  inquiry: boolean;
}

/**
 * The open chargeback on this order, or null.
 * SP-M5d finishes this. Today every dispute puts the same CHARGEBACK hold on the order and
 * nothing saved says which ones are inquiries, so each one is treated as a real chargeback,
 * which is the careful answer. When MarketDispute exists, set `inquiry` from its status, and
 * let refundablePayment() in refund.ts through for a full refund on an inquiry.
 */
export async function findOpenChargeback(tx: Prisma.TransactionClient, orderId: string): Promise<OpenChargeback | null> {
  return (await openDispute(tx, orderId)) ? { inquiry: false } : null;
}

/** Refunding a payment the bank is already taking back would pay the buyer twice. `isFull` means everything left of the payment. */
export function chargebackRefusal(open: OpenChargeback | null, isFull: boolean): Check {
  if (!open || (open.inquiry && isFull)) return { ok: true };
  if (open.inquiry) return { ok: false, code: "inquiry_open", message: "The buyer's bank has asked about this payment. Until that's closed, only a full refund of the whole order is possible." };
  return { ok: false, code: "chargeback_open", message: "The buyer has disputed this payment with their bank, and the bank decides who gets the money. A refund now could pay the buyer twice, so it isn't possible while the dispute is open." };
}
