// Stripe often works out its fee up to an hour after the payment, so the fee has
// its own ledger journal, posted once it's known. Nothing is paid out before that.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind } from "./connect-errors";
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

export interface MissingFees {
  settled: number;
  /** Stripe doesn't know yet, which is normal for up to an hour after a payment. The next run asks again. */
  pending: number;
  failed: number;
  /** Ran out of time, or there are more than one run looks at. */
  more: boolean;
}

/**
 * Asks Stripe for the fee of every payment that still has none, in case its event never came. A refunded order has no
 * payout to do it. With none missing Stripe isn't asked at all. Payments from the other Stripe mode are left alone.
 */
export async function settleMissingFees(loadGateway: () => Promise<StripeGateway>, opts: { limit?: number; budgetMs?: number } = {}): Promise<MissingFees> {
  const { limit = 200, budgetMs = 8_000 } = opts;
  const stopAt = Date.now() + budgetMs;
  const report: MissingFees = { settled: 0, pending: 0, failed: 0, more: false };
  const missing = { status: "PAID" as const, processingFeeCents: null, stripePaymentIntentId: { not: null }, stripeChargeId: { not: null } };
  if (!(await db.marketPayment.findFirst({ where: missing, select: { id: true } }))) return report;
  const gateway = await loadGateway();
  const rows = await db.marketPayment.findMany({ where: { ...missing, simulated: gateway.kind === "simulated" }, orderBy: [{ paidAt: "asc" }, { id: "asc" }], take: limit + 1, select: { id: true } });
  report.more = rows.length > limit;
  for (const { id } of rows.slice(0, limit)) {
    if (Date.now() >= stopAt) return { ...report, more: true };
    try {
      const r = await settleProcessingFee(gateway, id);
      if (r === "settled" || r === "pending") report[r] += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] card fee not settled:", id, errorKind(err));
    }
  }
  return report;
}

/** For the daily job. Null when it couldn't be done, so the steps after it still run. */
export async function trySettleMissingFees(loadGateway: () => Promise<StripeGateway>, opts: { budgetMs?: number } = {}): Promise<MissingFees | null> {
  try {
    return await settleMissingFees(loadGateway, opts);
  } catch (err) {
    console.error("[market] missing card fees not checked:", errorKind(err));
    return null;
  }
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
