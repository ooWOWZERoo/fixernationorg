// Test payments, on the development Preview only. Each one changes what the
// simulated Stripe answers, then runs the same code a real payment does.
import { randomBytes } from "crypto";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { BuyerError, MarketError } from "./errors";
import { finalizeMarketPayment, type FinalizeState } from "./finalize";
import { getGateway, type StripeGateway } from "./gateway";
import { decideSimulatedDispute, openSimulatedDispute, paySimulatedSession, reportSimulatedFee } from "./gateway/simulated-pay";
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

export type SimulatedEvent = "dispute" | "inquiry" | "fraud_warning" | "refund";

async function deliver(gateway: StripeGateway, type: string, object: Record<string, unknown>): Promise<void> {
  const reply = await handleMarketEvent({ id: "evt_sim_" + randomBytes(12).toString("hex"), type: type as Stripe.Event.Type, data: { object } }, async () => gateway);
  if (reply?.status !== 200) throw new BuyerError("simulation_failed", "The test event wasn't handled. Check the logs.", 500);
}

/** Does what the buyer's bank or somebody in Stripe's dashboard would, then sends the webhook handler the event Stripe would send for it. */
export async function simulateEvent(gateway: StripeGateway, a: { orderId: string; kind: SimulatedEvent; by: AuditBy }): Promise<void> {
  const { id, totalCents, stripeChargeId, stripePaymentIntentId } = await testPayment(a.orderId);
  if (!stripeChargeId || !stripePaymentIntentId) throw new BuyerError("not_paid", "This order isn't paid yet.");
  const n = randomBytes(12).toString("hex");
  const about = { charge: stripeChargeId, payment_intent: stripePaymentIntentId };
  const disputeId = await db.$transaction(async (tx) => {
    await marketAuditTx(tx, "market.simulated." + a.kind, { ...a.by, resource: "MarketOrder", resourceId: a.orderId, metadata: { paymentId: id, amountCents: totalCents, simulated: true } });
    return a.kind === "dispute" || a.kind === "inquiry" ? (await openSimulatedDispute(settingStore(tx), { chargeId: stripeChargeId, seed: n, inquiry: a.kind === "inquiry" })).id : null;
  });
  if (disputeId) return deliver(gateway, "charge.dispute.created", { id: disputeId, ...about });
  if (a.kind === "fraud_warning") return deliver(gateway, "radar.early_fraud_warning.created", { id: "issfr_sim_" + n, ...about, fraud_type: "made_with_stolen_card", actionable: true });
  return deliver(gateway, "charge.refunded", { id: stripeChargeId, payment_intent: stripePaymentIntentId, transfer_group: null, amount_refunded: totalCents });
}

export const BANK_DECISIONS = ["win", "lose", "escalate", "close_inquiry"] as const;
export type BankDecision = (typeof BANK_DECISIONS)[number];

/** The bank makes up its mind about a test dispute. Winning one that was lost works too. */
export async function simulateBank(gateway: StripeGateway, a: { chargebackId: string; what: BankDecision; by: AuditBy }): Promise<void> {
  const c = await db.marketChargeback.findFirst({ where: { id: a.chargebackId, simulated: true }, select: { stripeDisputeId: true } });
  if (!c) throw new BuyerError("not_simulated", "This isn't a test dispute, so there's nothing to simulate.");
  try {
    await db.$transaction(async (tx) => {
      await decideSimulatedDispute(settingStore(tx), c.stripeDisputeId, a.what);
      await marketAuditTx(tx, "market.simulated.bank", { ...a.by, resource: "MarketChargeback", resourceId: a.chargebackId, metadata: { what: a.what, simulated: true } });
    });
  } catch (err) {
    if (err instanceof MarketError && err.code === "simulated_dispute_closed") throw new BuyerError(err.code, "The bank can't do that to this dispute now.");
    throw err;
  }
  await deliver(gateway, a.what === "escalate" ? "charge.dispute.funds_withdrawn" : "charge.dispute.closed", { id: c.stripeDisputeId });
}
