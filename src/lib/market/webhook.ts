// Marketplace side of the Stripe webhook. It answers null for an event that isn't
// ours, before anything is claimed or written, and the older handlers go on as before.
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind } from "./connect-errors";
import { closeOpenPayment } from "./close-payment";
import { mayHaveUnrecordedPayment, mustBeRecorded, ownerByGroup, ownerOfCharge, ownerOfGroup, recordedPayment, type LoadGateway, type Owner } from "./charge-owner";
import { alertNoOrder, syncChargeback } from "./chargebacks";
import { MarketError } from "./errors";
import { claimEvent, completeEvent, failEvent } from "./event-log";
import { finalizeMarketPayment, findSessionPayment } from "./finalize";
import { getGateway, type StripeGateway } from "./gateway";
import { OUR_TRANSFER_GROUP } from "./gateway/guards";
import { holdForReview } from "./holds";
import { recordFraudWarning } from "./fraud-warnings";
import { lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { settleProcessingFee } from "./processing-fee";
import { flaggedOutsideCents, ourRefund, outsideRefId, outsideRefunds, recoverRefunds, refundBounced, runRefund } from "./refund";

export interface MarketEventReply {
  status: 200 | 409 | 500;
  body: Record<string, unknown>;
}

type EventLike = Pick<Stripe.Event, "id" | "type"> & { data: { object: unknown } };

/** What an event is about. The payment is null when the mark is ours but there's no such order here. */
type Target =
  | { kind: "session"; sessionId: string }
  | { kind: "payment"; paymentId: string | null }
  | { kind: "dispute"; disputeId: string }
  | { kind: "warning"; paymentId: string | null }
  /** A dispute or fraud warning on a book or a membership. Nothing else here handles those, so it's marked as done. */
  | { kind: "ignored" };

const refId = (v: string | { id: string } | null | undefined): string | null => (!v ? null : typeof v === "string" ? v : v.id);
const isDispute = (type: string) => type.startsWith("charge.dispute.");
const paymentTarget = (owner: Owner | null): Target | null => owner && { kind: "payment", paymentId: owner.paymentId };

/**
 * For disputes and warnings Stripe is asked about every charge we don't know. A site where the
 * marketplace has no Stripe can't ask and can't have sold anything, so there it isn't ours.
 */
async function ownerOrAsk(chargeId: string | null, paymentIntentId: string | null, loadGateway: LoadGateway): Promise<Owner | null> {
  const known = await ownerOfCharge(chargeId, paymentIntentId);
  if (known || !chargeId) return known;
  let gateway: StripeGateway;
  try {
    gateway = await loadGateway();
  } catch (err) {
    if (await mayHaveUnrecordedPayment()) throw err;
    return null;
  }
  return ownerByGroup(gateway, chargeId);
}

/** Null means the event belongs to books, memberships or something else on this Stripe account. */
async function findTarget(event: EventLike, loadGateway: LoadGateway): Promise<Target | null> {
  if (isDispute(event.type)) {
    const d = event.data.object as Stripe.Dispute;
    // Ours from before, whatever the event says about its charge.
    if (await db.marketChargeback.findUnique({ where: { stripeDisputeId: d.id }, select: { id: true } })) return { kind: "dispute", disputeId: d.id };
    return (await ownerOrAsk(refId(d.charge), refId(d.payment_intent), loadGateway)) ? { kind: "dispute", disputeId: d.id } : { kind: "ignored" };
  }
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.expired": {
      // Every checkout we start carries our order id, so no lookup is needed to rule the others out.
      const s = event.data.object as Stripe.Checkout.Session;
      return s.metadata?.marketOrderId ? { kind: "session", sessionId: s.id } : null;
    }
    case "charge.updated":
    case "charge.refunded": {
      const c = event.data.object as Stripe.Charge;
      const known = await ownerOfCharge(c.id, refId(c.payment_intent));
      return paymentTarget(known ?? (c.transfer_group?.startsWith(OUR_TRANSFER_GROUP) ? await ownerOfGroup(c.transfer_group) : null));
    }
    case "refund.failed": {
      const r = event.data.object as Stripe.Refund;
      const chargeId = refId(r.charge);
      const known = await ownerOfCharge(chargeId, refId(r.payment_intent));
      if (known || !chargeId) return paymentTarget(known);
      // It doesn't say which order the charge was for. That only matters while one of ours could be unrecorded.
      if (!(await mayHaveUnrecordedPayment())) return null;
      return paymentTarget(await ownerByGroup(await loadGateway(), chargeId));
    }
    case "radar.early_fraud_warning.created": {
      const w = event.data.object as Stripe.Radar.EarlyFraudWarning;
      const owner = await ownerOrAsk(refId(w.charge), refId(w.payment_intent), loadGateway);
      return owner ? { kind: "warning", paymentId: owner.paymentId } : { kind: "ignored" };
    }
    default:
      return null;
  }
}

async function closeExpired(gateway: StripeGateway, sessionId: string): Promise<void> {
  const session = await gateway.retrieveCheckoutSession(sessionId);
  if (session.paymentStatus === "paid") {
    await finalizeMarketPayment(gateway, sessionId);
    return;
  }
  if (session.status !== "expired") throw new MarketError("session_unclear", "Stripe doesn't say this checkout has ended.");
  const payment = await findSessionPayment(session);
  await db.$transaction((tx) => closeOpenPayment(tx, { paymentId: payment.id, outcome: "EXPIRED", reason: "session_expired", by: "system", now: new Date() }));
}

/** cents as dollars, for admins. */
const dollars = (cents: number) => "$" + (cents / 100).toFixed(2);

async function handle(event: EventLike, target: Exclude<Target, { kind: "ignored" }>, gateway: StripeGateway): Promise<void> {
  if (target.kind === "session") {
    if (event.type === "checkout.session.expired") return closeExpired(gateway, target.sessionId);
    const { state } = await finalizeMarketPayment(gateway, target.sessionId);
    // We take cards only, so a finished checkout is always paid. Anything else needs a look.
    if (state === "not_paid") throw new MarketError("payment_not_paid", "Stripe says this checkout is finished but not paid.");
    return;
  }
  // Only the id counts. What the event says about the dispute may be old by now.
  if (target.kind === "dispute") return void (await syncChargeback(gateway, target.disputeId));
  if (target.kind === "warning") {
    const w = event.data.object as Stripe.Radar.EarlyFraudWarning;
    if (target.paymentId === null) return alertNoOrder("fraud_warning", w.id);
    return recordFraudWarning({ id: w.id, chargeId: refId(w.charge) ?? "", fraudType: w.fraud_type, actionable: w.actionable }, await mustBeRecorded(gateway, target.paymentId));
  }
  switch (event.type) {
    case "charge.updated": {
      const payment = await recordedPayment(gateway, target.paymentId);
      if (payment) await settleProcessingFee(gateway, payment.id);
      return;
    }
    case "charge.refunded": {
      const charge = event.data.object as Stripe.Charge;
      const payment = await mustBeRecorded(gateway, target.paymentId);
      // One of ours that we had given up on. It belongs in the ledger before anything is compared.
      await recoverRefunds(gateway, payment);
      const { cents: outsideCents, madeCents } = await outsideRefunds(gateway, payment, charge.amount_refunded);
      // Every cent of it is a refund we started ourselves.
      if (outsideCents <= 0) return;
      const reason = "A refund was made in the Stripe Dashboard, " + dollars(outsideCents) + " in all so far. It isn't in our ledger, and nobody has decided which seller it belongs to.";
      await db.$transaction(async (tx) => {
        await lockOrder(tx, payment.orderId);
        // An admin has seen this much, or is about to. Only more than that is news.
        if (madeCents <= (await flaggedOutsideCents(tx, payment))) return;
        // The note can be word for word the last one, when a refund replaces a failed one. It's still news.
        await holdForReview(tx, { orderId: payment.orderId, refId: outsideRefId(payment, madeCents), note: reason, by: "system", now: new Date() });
        await marketAuditTx(tx, "market.refund.external", { actor: "system", resource: "MarketPayment", resourceId: payment.id, metadata: { orderId: payment.orderId, eventId: event.id, refundedCents: outsideCents, simulated: payment.simulated } });
        await alertAdmins(tx, payment.orderId, "A marketplace refund needs sorting out", reason);
      });
      return;
    }
    case "refund.failed": {
      const refund = event.data.object as Stripe.Refund;
      const payment = await mustBeRecorded(gateway, target.paymentId);
      const ours = await ourRefund(payment.id, refund);
      if (ours) {
        // One that isn't in the ledger yet is simply undone. Otherwise an admin has to decide what's next.
        if (ours.status === "PENDING") await runRefund(gateway, ours.id, { resumed: true, by: "system" });
        await refundBounced(ours.id, "system");
        return;
      }
      const reason = "A refund of " + dollars(refund.amount) + " didn't reach the buyer (" + refund.id + "). Check it in Stripe.";
      await db.$transaction(async (tx) => {
        await lockOrder(tx, payment.orderId);
        const isNew = await holdForReview(tx, { orderId: payment.orderId, refId: refund.id, note: reason, by: "system", now: new Date() });
        await marketAuditTx(tx, "market.refund.failed", { actor: "system", resource: "MarketPayment", resourceId: payment.id, metadata: { orderId: payment.orderId, eventId: event.id, refundId: refund.id, amountCents: refund.amount, simulated: payment.simulated } });
        if (isNew) await alertAdmins(tx, payment.orderId, "A marketplace refund failed", reason);
      });
      return;
    }
    default:
      throw new MarketError("event_unhandled", "No handler for " + event.type + ".");
  }
}

/** Call it before the other handlers. Null means carry on. Otherwise send the reply and stop. */
export async function handleMarketEvent(event: EventLike, loadGateway: LoadGateway = getGateway): Promise<MarketEventReply | null> {
  let target: Target | null;
  try {
    target = await findTarget(event, loadGateway);
  } catch (err) {
    // It may be about one of our orders, so Stripe should send it again.
    console.error("[market] couldn't tell whether an event is ours:", event.id, event.type, errorKind(err));
    return { status: 500, body: { error: "We couldn't check what this event is about. Stripe will try again." } };
  }
  if (!target) return null;
  const claim = await claimEvent(event.id, event.type);
  if (claim.state === "already_done") return { status: 200, body: { received: true } };
  // An error makes Stripe try again later, in case the request that has it dies.
  if (claim.claimedAt === null) return { status: 409, body: { error: "This event is already being handled." } };
  try {
    if (target.kind !== "ignored") await handle(event, target, await loadGateway());
    await completeEvent(event.id, claim.claimedAt);
    return { status: 200, body: { received: true } };
  } catch (err) {
    console.error("[market] webhook event failed:", event.id, event.type, errorKind(err));
    await failEvent(event.id, claim.claimedAt, err).catch((e) => console.error("[market] could not mark the event as failed:", event.id, errorKind(e)));
    return { status: 500, body: { error: "This event couldn't be handled. Stripe will try again." } };
  }
}
