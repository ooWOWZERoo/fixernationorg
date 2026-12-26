// Stripe often works out its fee up to an hour after the payment, so the fee has
// its own ledger journal, posted once it's known. Nothing is paid out before that.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { FeesPendingError, MarketError } from "./errors";
import { processingEntries, splitProcessingFee } from "./finalize-core";
import type { StripeGateway } from "./gateway/types";
import { postJournal } from "./ledger";
import { lockOrder } from "./order-changes";

export type FeeResult = "settled" | "already_settled" | "pending" | "not_paid";

/**
 * Posts order:<id>:processing:<paymentId> once Stripe has reported its fee.
 * "pending" is normal: call it again later. Safe to run twice, or twice at once.
 */
export async function settleProcessingFee(gateway: StripeGateway, paymentId: string): Promise<FeeResult> {
  const payment = await db.marketPayment.findUniqueOrThrow({ where: { id: paymentId } });
  if (payment.status !== "PAID" || !payment.stripePaymentIntentId || !payment.stripeChargeId) return "not_paid";
  if (payment.processingFeeCents !== null) return "already_settled";
  if (payment.simulated !== (gateway.kind === "simulated")) throw new MarketError("wrong_stripe_mode", "This payment was made in a different Stripe mode from the one that's on now.");

  let fees;
  try {
    fees = await gateway.retrievePaymentIntentFees(payment.stripePaymentIntentId);
  } catch (err) {
    if (err instanceof FeesPendingError) return "pending";
    throw err;
  }
  const { feeCents } = fees;
  if (fees.chargeId !== payment.stripeChargeId) throw new MarketError("charge_changed", "Stripe reports a different charge for this payment.");
  if (!Number.isSafeInteger(feeCents) || feeCents < 0) throw new MarketError("fee_invalid", "Stripe reported a fee we can't use.");

  const chargeId = payment.stripeChargeId;
  return db.$transaction((tx) => post(tx, { paymentId, orderId: payment.orderId, chargeId, feeCents, simulated: payment.simulated }), { timeout: 20_000 });
}

async function post(tx: Prisma.TransactionClient, p: { paymentId: string; orderId: string; chargeId: string; feeCents: number; simulated: boolean }): Promise<FeeResult> {
  await lockOrder(tx, p.orderId);
  const { count } = await tx.marketPayment.updateMany({ where: { id: p.paymentId, status: "PAID", processingFeeCents: null }, data: { processingFeeCents: p.feeCents } });
  if (count === 0) return "already_settled";
  const subOrders = await tx.marketSubOrder.findMany({ where: { orderId: p.orderId }, include: { lines: { orderBy: { id: "asc" } } }, orderBy: { id: "asc" } });
  const shares = splitProcessingFee(p.feeCents, subOrders);
  // A booking has two payments, and each brings a fee of its own.
  const before = new Map(subOrders.flatMap((s) => s.lines.map((l) => [l.id, l.processingFeeCents ?? 0] as const)));
  for (const s of shares) await tx.marketOrderLine.update({ where: { id: s.lineId }, data: { processingFeeCents: before.get(s.lineId)! + s.cents } });
  for (const sub of subOrders) {
    const own = shares.filter((s) => s.subOrderId === sub.id);
    const sellerCents = own.reduce((a, s) => a + (s.paidBy === "SELLER" ? s.cents : 0), 0);
    await tx.marketSubOrder.update({ where: { id: sub.id }, data: { processingFeeCents: (sub.processingFeeCents ?? 0) + own.reduce((a, s) => a + s.cents, 0), sellerNetCents: { decrement: sellerCents } } });
  }
  if (p.feeCents > 0) {
    await postJournal({ journalId: "order:" + p.orderId + ":processing:" + p.paymentId, simulated: p.simulated, entries: processingEntries(p.orderId, p.chargeId, p.feeCents, shares) }, { tx });
  }
  await marketAuditTx(tx, "market.payment.fee_settled", { actor: "system", resource: "MarketPayment", resourceId: p.paymentId, metadata: { orderId: p.orderId, feeCents: p.feeCents, simulated: p.simulated } });
  return "settled";
}
