// Early fraud warnings: a card network thinks a payment was fraud and says so before any dispute.
// The order's payouts stop and an admin decides. Nothing is refunded by itself.
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { isOwnDispute } from "./chargeback-actions";
import { FRAUD_QUEUE_PATH, OWN_WARNING_TEXT } from "./chargeback-text";
import { MarketRuleError } from "./errors";
import { holdWholeOrder, releasePayoutHold, requireNote } from "./holds";
import { lockOrder } from "./order-changes";
import { notifyAdmins } from "./order-notify";
import { maskText } from "./scrub";
import { TX_OPTIONS } from "./transfers";

export interface FraudWarningEvent {
  id: string;
  chargeId: string;
  fraudType: string;
  actionable: boolean;
}

/** Once per warning, however often Stripe tells us. */
export async function recordFraudWarning(w: FraudWarningEvent, payment: { orderId: string; simulated: boolean }): Promise<void> {
  const { orderId, simulated } = payment;
  await db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    if (await tx.marketFraudWarning.findUnique({ where: { id: w.id }, select: { id: true } })) {
      await tx.marketFraudWarning.update({ where: { id: w.id }, data: { actionable: w.actionable } });
      return;
    }
    await tx.marketFraudWarning.create({ data: { id: w.id, stripeChargeId: w.chargeId, orderId, fraudType: w.fraudType, actionable: w.actionable, simulated } });
    const held = await holdWholeOrder(tx, { orderId, reason: "FRAUD_WARNING", refId: w.id, note: "The card network sent a fraud warning about this payment.", by: "system", now: new Date() });
    await marketAuditTx(tx, "market.fraud_warning.received", { actor: "system", resource: "MarketFraudWarning", resourceId: w.id, metadata: { orderId, fraudType: w.fraudType, actionable: w.actionable, held, simulated } });
    await notifyAdmins(tx, { type: "MARKET_CHARGEBACK", title: "A payment may be fraud", body: "The card network sent a warning about a marketplace payment. Payouts for the order are on hold. Decide whether to refund it, because a dispute often follows.", link: FRAUD_QUEUE_PATH });
  }, TX_OPTIONS);
}

/** Somebody looked at it. Its own hold goes, and any other hold on the order stays. The route checks that it's a Super Admin. */
export async function handleFraudWarning(a: { id: string; note: string; by: AuditBy }): Promise<void> {
  const note = requireNote(a.note);
  await db.$transaction(async (tx) => {
    const head = await tx.marketFraudWarning.findUnique({ where: { id: a.id }, select: { orderId: true } });
    if (!head) throw new MarketRuleError("not_found", "That warning doesn't exist.", 404);
    if (head.orderId) {
      await lockOrder(tx, head.orderId);
      if (await isOwnDispute(tx, head.orderId, a.by.actor.id ?? "")) throw new MarketRuleError("own_dispute", OWN_WARNING_TEXT, 403);
    }
    const now = new Date();
    const { count } = await tx.marketFraudWarning.updateMany({ where: { id: a.id, handledAt: null }, data: { handledAt: now, handledBy: a.by.actor.id ?? "unknown" } });
    if (count === 0) throw new MarketRuleError("already_handled", "Somebody already dealt with this warning. Reload the page.");
    const holds = await tx.marketPayoutHold.findMany({ where: { reason: "FRAUD_WARNING", refId: a.id, releasedAt: null }, orderBy: { id: "asc" }, select: { id: true } });
    for (const h of holds) await releasePayoutHold(tx, { holdId: h.id, note, by: a.by, now });
    await marketAuditTx(tx, "market.fraud_warning.handled", { ...a.by, resource: "MarketFraudWarning", resourceId: a.id, metadata: { orderId: head.orderId, released: holds.length, note: maskText(note) } });
  }, TX_OPTIONS);
}
