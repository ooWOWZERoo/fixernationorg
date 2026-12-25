import { MarketError } from "./errors";
import { finalizeMarketPayment } from "./finalize";
import type { StripeGateway } from "./gateway/types";

/**
 * What to do with a checkout that Stripe says is finished. Must finish the order or throw.
 * "released" means nothing was charged, so the order was canceled and its stock given back.
 */
export type PaidSessionHook = (gateway: StripeGateway, sessionId: string) => Promise<void | "released">;

export const onPaidSession: PaidSessionHook = async (gateway, sessionId) => {
  const { state } = await finalizeMarketPayment(gateway, sessionId);
  if (state === "not_paid") throw new MarketError("payment_not_paid", "Stripe says this checkout is finished but not paid.");
  if (state === "not_charged") return "released";
};
