// Marketplace side of the Stripe webhook. It answers null for an event that isn't
// ours, before anything is claimed or written, and the older handlers go on as before.
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind } from "./connect-errors";
import { closeOpenPayment } from "./close-payment";
import { GatewayIdMismatchError, MarketError, SimulatedNotFoundError } from "./errors";
import { claimEvent, completeEvent, failEvent } from "./event-log";
import { finalizeMarketPayment, findSessionPayment } from "./finalize";
import { getGateway, type StripeGateway } from "./gateway";
import { OUR_TRANSFER_GROUP } from "./gateway/guards";
import { holdForReview, holdWholeOrder } from "./holds";
import { lockOrder } from "./order-changes";
import { alertAdmins } from "./order-notify";
import { settleProcessingFee } from "./processing-fee";
import { flaggedOutsideCents, ourRefund, outsideRefId, outsideRefunds, recoverRefunds, refundBounced, runRefund } from "./refund";

export interface MarketEventReply {
  status: 200 | 409 | 500;
  body: Record<string, unknown>;
}

type LoadGateway = () => Promise<StripeGateway>;
type EventLike = Pick<Stripe.Event, "id" | "type"> & { data: { object: unknown } };

/** Which of our payments an event is about. The payment is null when the mark is ours but there's no such order here. */
type Target = { kind: "session"; sessionId: string } | { kind: "payment"; paymentId: string | null };

const refId = (v: string | { id: string } | null | undefined): string | null => (!v ? null : typeof v === "string" ? v : v.id);

async function paymentForGroup(transferGroup: string): Promise<Target> {
  const payment = await db.marketPayment.findFirst({
    where: { order: { transferGroup }, stripeCheckoutSessionId: { not: null } },
    orderBy: { attempt: "desc" },
    select: { id: true },
  });
  return { kind: "payment", paymentId: payment?.id ?? null };
}

async function paymentForCharge(chargeId: string | null, paymentIntentId: string | null): Promise<Target | null> {
  const ids = [...(chargeId ? [{ stripeChargeId: chargeId }] : []), ...(paymentIntentId ? [{ stripePaymentIntentId: paymentIntentId }] : [])];
  const payment = ids.length > 0 ? await db.marketPayment.findFirst({ where: { OR: ids }, select: { id: true } }) : null;
  return payment && { kind: "payment", paymentId: payment.id };
}

/** After this long, a checkout that ended is taken to have ended unpaid. */
const RECENTLY_CLOSED_MS = 24 * 60 * 60_000;

/**
 * Whether one of our checkouts could have been paid without us knowing yet. Most
 * were simply abandoned, and those mustn't drag book and membership events in here.
 */
async function mayHaveUnrecordedPayment(): Promise<boolean> {
  const found = await db.marketPayment.findFirst({
    where: {
      stripeCheckoutSessionId: { not: null }, stripeChargeId: null,
      OR: [{ status: "OPEN" }, { status: { in: ["EXPIRED", "CANCELED"] }, updatedAt: { gte: new Date(Date.now() - RECENTLY_CLOSED_MS) } }],
    },
    select: { id: true },
  });
  return found !== null;
}

/** The order group on a charge we have no record of. Null when it can't be ours. */
async function groupOfCharge(chargeId: string, loadGateway: LoadGateway): Promise<string | null> {
  const gateway = await loadGateway();
  try {
    const { transferGroup } = await gateway.retrieveCharge(chargeId);
    return transferGroup?.startsWith(OUR_TRANSFER_GROUP) ? transferGroup : null;
  } catch (err) {
    // A real charge while Stripe is simulated, or the other way round.
    if (err instanceof GatewayIdMismatchError || err instanceof SimulatedNotFoundError) return null;
    throw err;
  }
}

/** Null means the event belongs to books, memberships or something else on this Stripe account. */
async function findTarget(event: EventLike, loadGateway: LoadGateway): Promise<Target | null> {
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
      const known = await paymentForCharge(c.id, refId(c.payment_intent));
      return known ?? (c.transfer_group?.startsWith(OUR_TRANSFER_GROUP) ? paymentForGroup(c.transfer_group) : null);
    }
    case "refund.failed":
    case "charge.dispute.created": {
      const o = event.data.object as Stripe.Refund | Stripe.Dispute;
      const chargeId = refId(o.charge);
      const known = await paymentForCharge(chargeId, refId(o.payment_intent));
      if (known || !chargeId) return known;
      // These don't say which order the charge was for. It only matters while one of ours could be unrecorded.
      if (!(await mayHaveUnrecordedPayment())) return null;
      const group = await groupOfCharge(chargeId, loadGateway);
      return group ? paymentForGroup(group) : null;
    }
    default:
      return null;
  }
}

/** Finishes the payment first when the event overtook it. Null while Stripe still says it's unpaid. */
async function recordedPayment(gateway: StripeGateway, paymentId: string | null) {
  const payment = paymentId && (await db.marketPayment.findUnique({ where: { id: paymentId } }));
  if (!payment) throw new MarketError("payment_unknown", "This charge is marked as ours, but no order here matches it.");
  if (payment.status === "PAID") return payment;
  if (!payment.stripeCheckoutSessionId) throw new MarketError("payment_unknown", "This payment has no checkout to look up.");
  const { state } = await finalizeMarketPayment(gateway, payment.stripeCheckoutSessionId);
  return state === "not_paid" || state === "not_charged" ? null : db.marketPayment.findUniqueOrThrow({ where: { id: paymentId } });
}

async function mustBeRecorded(gateway: StripeGateway, paymentId: string | null) {
  const payment = await recordedPayment(gateway, paymentId);
  // There's a charge, so Stripe's answer about the checkout is only behind. Its next try will find it paid.
  if (!payment) throw new MarketError("payment_not_paid", "Stripe has a charge for this checkout but doesn't call it paid yet.");
  return payment;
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

async function handle(event: EventLike, target: Target, gateway: StripeGateway): Promise<void> {
  if (target.kind === "session") {
    if (event.type === "checkout.session.expired") return closeExpired(gateway, target.sessionId);
    const { state } = await finalizeMarketPayment(gateway, target.sessionId);
    // We take cards only, so a finished checkout is always paid. Anything else needs a look.
    if (state === "not_paid") throw new MarketError("payment_not_paid", "Stripe says this checkout is finished but not paid.");
    return;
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
    case "charge.dispute.created": {
      const dispute = event.data.object as Stripe.Dispute;
      const payment = await mustBeRecorded(gateway, target.paymentId);
      await db.$transaction(async (tx) => {
        await lockOrder(tx, payment.orderId);
        const placed = await holdWholeOrder(tx, { orderId: payment.orderId, reason: "CHARGEBACK", refId: dispute.id, note: "The buyer's bank opened a dispute for " + dollars(dispute.amount) + ".", by: "system", now: new Date() });
        if (placed === 0) return;
        await marketAuditTx(tx, "market.dispute.opened", { actor: "system", resource: "MarketPayment", resourceId: payment.id, metadata: { orderId: payment.orderId, eventId: event.id, disputeId: dispute.id, amountCents: dispute.amount, held: placed, simulated: payment.simulated } });
        await alertAdmins(tx, payment.orderId, "A marketplace payment is disputed", "The buyer's bank opened a dispute for " + dollars(dispute.amount) + ". Payouts for this order are on hold. Answer the dispute in Stripe before its deadline.");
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
    await handle(event, target, await loadGateway());
    await completeEvent(event.id, claim.claimedAt);
    return { status: 200, body: { received: true } };
  } catch (err) {
    console.error("[market] webhook event failed:", event.id, event.type, errorKind(err));
    await failEvent(event.id, claim.claimedAt, err).catch((e) => console.error("[market] could not mark the event as failed:", event.id, errorKind(e)));
    return { status: 500, body: { error: "This event couldn't be handled. Stripe will try again." } };
  }
}
