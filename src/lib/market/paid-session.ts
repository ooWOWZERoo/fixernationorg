import { MarketError } from "./errors";
import type { StripeGateway } from "./gateway/types";

/** What to do with a checkout that Stripe says is paid. Must finish the order or throw. */
export type PaidSessionHook = (gateway: StripeGateway, sessionId: string) => Promise<void>;

/**
 * SP-M3b replaces the body with finalizeMarketPayment(gateway, sessionId). Until
 * then it throws, so a paid order keeps its stock and shows up in the report.
 */
export const onPaidSession: PaidSessionHook = async () => {
  throw new MarketError("m3b_not_built", "This checkout was paid, but finishing paid orders is built in SP-M3b.");
};
