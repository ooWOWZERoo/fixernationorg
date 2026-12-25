// Asks Stripe about an order that isn't finished here yet. For the page a buyer
// comes back to, and for admins. Works with the marketplace off.
import { db } from "@/lib/db";
import { errorKind } from "./connect-errors";
import { finalizeMarketPayment, type FinalizeState } from "./finalize";
import { getGateway, type StripeGateway } from "./gateway";
import { settleProcessingFee, type FeeResult } from "./processing-fee";
import { within } from "./reservations";

const PAGE_WAIT_MS = 8_000;

export type OrderCheck = { payment: FinalizeState; fee: FeeResult } | { payment: "nothing_to_check"; fee: null };

const latestWithSession = (orderId: string) =>
  db.marketPayment.findFirst({ where: { orderId, stripeCheckoutSessionId: { not: null } }, orderBy: { attempt: "desc" }, select: { id: true, status: true, stripeCheckoutSessionId: true, processingFeeCents: true } });

/** Records the payment if Stripe has one, then its fee if that's known. */
export async function checkOrderWithStripe(orderId: string, loadGateway: () => Promise<StripeGateway> = getGateway): Promise<OrderCheck> {
  const payment = await latestWithSession(orderId);
  if (!payment?.stripeCheckoutSessionId) return { payment: "nothing_to_check", fee: null };
  const gateway = await loadGateway();
  const state = payment.status === "PAID" ? "already_paid" : (await finalizeMarketPayment(gateway, payment.stripeCheckoutSessionId)).state;
  return { payment: state, fee: state === "not_paid" || state === "not_charged" ? "not_paid" : await settleProcessingFee(gateway, payment.id) };
}

/**
 * Runs before the buyer's order page is shown, so the payment is recorded even if
 * the webhook never comes. `returned` only means "worth asking": Stripe decides.
 * False when Stripe couldn't be asked. Never throws.
 */
export async function finishOnView(orderId: string, returned: boolean, loadGateway: () => Promise<StripeGateway> = getGateway): Promise<boolean> {
  try {
    const payment = await latestWithSession(orderId);
    if (!payment?.stripeCheckoutSessionId || payment.status === "PAID" || (payment.status !== "OPEN" && !returned)) return true;
    const { stripeCheckoutSessionId: sessionId } = payment;
    await within(loadGateway().then((g) => finalizeMarketPayment(g, sessionId)), PAGE_WAIT_MS);
    return true;
  } catch (err) {
    console.error("[market] payment wasn't checked on the order page:", orderId, errorKind(err));
    return false;
  }
}

/** When an admin opens an order: picks up a fee Stripe has reported since. Never throws. */
export async function settleOnView(orderId: string, loadGateway: () => Promise<StripeGateway> = getGateway): Promise<void> {
  try {
    // A booking can have two: its deposit and its balance.
    const waiting = await db.marketPayment.findMany({ where: { orderId, status: "PAID", processingFeeCents: null, stripeCheckoutSessionId: { not: null } }, orderBy: { attempt: "asc" }, select: { id: true } });
    if (waiting.length === 0) return;
    await within(loadGateway().then(async (g) => { for (const p of waiting) await settleProcessingFee(g, p.id); }), PAGE_WAIT_MS);
  } catch (err) {
    console.error("[market] fee wasn't checked on the order page:", orderId, errorKind(err));
  }
}
