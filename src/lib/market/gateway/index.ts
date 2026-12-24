import { getMarketFlags } from "../flags";
import { createLiveGateway } from "./live";
import { createDbSimulatedGateway } from "./simulated";
import { selectGatewayKind } from "./guards";
import type { StripeGateway } from "./types";

export type { StripeGateway } from "./types";

/**
 * The only Stripe entry point for marketplace code. Simulated is returned only
 * on the development Preview in simulated mode with no live key; anywhere else
 * a simulated request throws instead of falling back to something real.
 */
export async function getGateway(): Promise<StripeGateway> {
  const flags = await getMarketFlags();
  const kind = selectGatewayKind({
    vercelEnv: process.env.VERCEL_ENV,
    gitBranch: process.env.VERCEL_GIT_COMMIT_REF,
    stripeKey: process.env.STRIPE_SECRET_KEY,
    stripeMode: flags.stripeMode,
  });
  return kind === "simulated" ? createDbSimulatedGateway() : createLiveGateway();
}
