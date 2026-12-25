// Test payments, on the development Preview only. Each one changes what the
// simulated Stripe answers, then runs the same code a real payment does.
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { BuyerError } from "./errors";
import { finalizeMarketPayment, type FinalizeState } from "./finalize";
import { getGateway, type StripeGateway } from "./gateway";
import { paySimulatedSession, reportSimulatedFee } from "./gateway/simulated-pay";
import { settingStore } from "./gateway/simulated";
import { getMarketFlags } from "./flags";
import { lockOrder } from "./order-changes";
import { settleProcessingFee, type FeeResult } from "./processing-fee";
import { handleMarketEvent } from "./webhook";

/** Null everywhere except a site running the simulated Stripe. getGateway() has its own locks; this never gets past them. */
export async function loadSimulatedGateway(): Promise<StripeGateway | null> {
  if (process.env.VERCEL_ENV === "production" || (await getMarketFlags()).stripeMode !== "simulated") return null;
  try {
    const gateway = await getGateway();
    return gateway.kind === "simulated" ? gateway : null;
  } catch {
    return null;
  }
}

/** A balance page is open on this test booking and waits to be paid. */
export const hasOpenTestBalance = async (orderId: string): Promise<boolean> =>
  (await db.marketPayment.count({ where: { orderId, kind: "BALANCE", status: "OPEN", simulated: true, stripeCheckoutSessionId: { not: null }, expiresAt: { gt: new Date() } } })) > 0;

async function testPayment(orderId: string) {
  const payment = await db.marketPayment.findFirst({ where: { orderId, simulated: true, order: { simulated: true }, stripeCheckoutSessionId: { not: null } }, orderBy: { attempt: "desc" }, include: { order: { select: { transferGroup: true } } } });
  if (!payment?.stripeCheckoutSessionId) throw new BuyerError("not_simulated", "This isn't a test order, so there's nothing to simulate.");
  return { ...payment, sessionId: payment.stripeCheckoutSessionId };
}

/** `late` lets an admin pay for an order that has already ended. A buyer can only pay for one that's waiting. */
export async function simulatePayment(gateway: StripeGateway, a: { orderId: string; feePending: boolean; late?: boolean; by: AuditBy }): Promise<FinalizeState> {
  const { id, sessionId, order } = await testPayment(a.orderId);
  await db.$transaction(async (tx) => {
    await lockOrder(tx, a.orderId);
    const { status } = await tx.marketPayment.findUniqueOrThrow({ where: { id }, select: { status: true } });
    if (status === "PAID") throw new BuyerError("already_paid", "This order is already paid.");
    if (status !== "OPEN" && !a.late) throw new BuyerError("checkout_ended", "This checkout has ended, so you need to start a new one.");
    const paid = await paySimulatedSession(settingStore(tx), { sessionId, transferGroup: order.transferGroup, feePending: a.feePending, evenIfEnded: a.late });
    await marketAuditTx(tx, "market.simulated.payment", {
      ...a.by, resource: "MarketOrder", resourceId: a.orderId,
      metadata: { paymentId: id, chargeId: paid.chargeId, amountCents: paid.amountCents, feePending: a.feePending, late: status !== "OPEN", simulated: true },
    });
  });
  return (await finalizeMarketPayment(gateway, sessionId)).state;
}

/** The fee Stripe would report within the hour. */
export async function simulateFeeReport(gateway: StripeGateway, a: { orderId: string; by: AuditBy }): Promise<FeeResult> {
  const { id, stripePaymentIntentId } = await testPayment(a.orderId);
  if (!stripePaymentIntentId) throw new BuyerError("not_paid", "This order isn't paid yet.");
  await db.$transaction(async (tx) => {
    await reportSimulatedFee(settingStore(tx), stripePaymentIntentId);
    await marketAuditTx(tx, "market.simulated.fee_reported", { ...a.by, resource: "MarketOrder", resourceId: a.orderId, metadata: { paymentId: id, simulated: true } });
  });
  return settleProcessingFee(gateway, id);
}

/** Sends the webhook handler the event Stripe would send for a dispute, or for a refund made in its dashboard. */
export async function simulateEvent(gateway: StripeGateway, a: { orderId: string; kind: "dispute" | "refund"; by: AuditBy }): Promise<void> {
  const { id, totalCents, stripeChargeId, stripePaymentIntentId } = await testPayment(a.orderId);
  if (!stripeChargeId || !stripePaymentIntentId) throw new BuyerError("not_paid", "This order isn't paid yet.");
  const n = randomBytes(12).toString("hex");
  await db.$transaction((tx) => marketAuditTx(tx, "market.simulated." + a.kind, { ...a.by, resource: "MarketOrder", resourceId: a.orderId, metadata: { paymentId: id, amountCents: totalCents, simulated: true } }));
  const event = a.kind === "dispute"
    ? { type: "charge.dispute.created" as const, data: { object: { id: "dp_sim_" + n, charge: stripeChargeId, payment_intent: stripePaymentIntentId, amount: totalCents } } }
    : { type: "charge.refunded" as const, data: { object: { id: stripeChargeId, payment_intent: stripePaymentIntentId, transfer_group: null, amount_refunded: totalCents } } };
  const reply = await handleMarketEvent({ id: "evt_sim_" + n, ...event }, async () => gateway);
  if (reply?.status !== 200) throw new BuyerError("simulation_failed", "The test event wasn't handled. Check the logs.", 500);
}
