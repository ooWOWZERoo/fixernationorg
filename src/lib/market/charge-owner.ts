// Whose charge is it? Books and memberships use the same Stripe account, so every Stripe event
// that names a charge starts here. For the webhook and for chargebacks.ts.
import { db } from "@/lib/db";
import { GatewayIdMismatchError, MarketError, SimulatedNotFoundError } from "./errors";
import { finalizeMarketPayment } from "./finalize";
import type { StripeGateway } from "./gateway";
import { OUR_TRANSFER_GROUP } from "./gateway/guards";

export type LoadGateway = () => Promise<StripeGateway>;

/** Our payment for a charge. Null when the charge has our mark but no order here fits it. */
export interface Owner {
  paymentId: string | null;
}

export async function ownerOfGroup(transferGroup: string): Promise<Owner> {
  const payment = await db.marketPayment.findFirst({
    where: { order: { transferGroup }, stripeCheckoutSessionId: { not: null } },
    orderBy: { attempt: "desc" },
    select: { id: true },
  });
  return { paymentId: payment?.id ?? null };
}

/** Only looks at charges we recorded. */
export async function ownerOfCharge(chargeId: string | null, paymentIntentId: string | null): Promise<Owner | null> {
  const ids = [...(chargeId ? [{ stripeChargeId: chargeId }] : []), ...(paymentIntentId ? [{ stripePaymentIntentId: paymentIntentId }] : [])];
  const payment = ids.length > 0 ? await db.marketPayment.findFirst({ where: { OR: ids }, select: { id: true } }) : null;
  return payment && { paymentId: payment.id };
}

/** After this long, a checkout that ended is taken to have ended unpaid. */
const RECENTLY_CLOSED_MS = 24 * 60 * 60_000;

/**
 * Whether one of our checkouts could have been paid without us knowing yet. Most
 * were simply abandoned, and those mustn't drag book and membership events in here.
 */
export async function mayHaveUnrecordedPayment(): Promise<boolean> {
  const found = await db.marketPayment.findFirst({
    where: {
      stripeCheckoutSessionId: { not: null }, stripeChargeId: null,
      OR: [{ status: "OPEN" }, { status: { in: ["EXPIRED", "CANCELED"] }, updatedAt: { gte: new Date(Date.now() - RECENTLY_CLOSED_MS) } }],
    },
    select: { id: true },
  });
  return found !== null;
}

/** Asks Stripe for the order group on a charge we have no record of. Null when it can't be ours. */
export async function ownerByGroup(gateway: StripeGateway, chargeId: string): Promise<Owner | null> {
  try {
    const { transferGroup } = await gateway.retrieveCharge(chargeId);
    return transferGroup?.startsWith(OUR_TRANSFER_GROUP) ? ownerOfGroup(transferGroup) : null;
  } catch (err) {
    // A real charge while Stripe is simulated, or the other way round.
    if (err instanceof GatewayIdMismatchError || err instanceof SimulatedNotFoundError) return null;
    throw err;
  }
}

/** Finishes the payment first when the event overtook it. Null while Stripe still says it's unpaid. */
export async function recordedPayment(gateway: StripeGateway, paymentId: string | null) {
  const payment = paymentId && (await db.marketPayment.findUnique({ where: { id: paymentId } }));
  if (!payment) throw new MarketError("payment_unknown", "This charge is marked as ours, but no order here matches it.");
  if (payment.status === "PAID") return payment;
  if (!payment.stripeCheckoutSessionId) throw new MarketError("payment_unknown", "This payment has no checkout to look up.");
  const { state } = await finalizeMarketPayment(gateway, payment.stripeCheckoutSessionId);
  return state === "not_paid" || state === "not_charged" ? null : db.marketPayment.findUniqueOrThrow({ where: { id: paymentId } });
}

export async function mustBeRecorded(gateway: StripeGateway, paymentId: string | null) {
  const payment = await recordedPayment(gateway, paymentId);
  // There's a charge, so Stripe's answer about the checkout is only behind. Its next try will find it paid.
  if (!payment) throw new MarketError("payment_not_paid", "Stripe has a charge for this checkout but doesn't call it paid yet.");
  return payment;
}
