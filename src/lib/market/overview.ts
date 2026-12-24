import { clearMarketFlagCache, getMarketFlags, marketEnv, type MarketFlags } from "./flags";
import { isBookingEnabledFor, isCheckoutEnabledFor, isMarketEnabledFor, isProduction, isProductionUnlocked } from "./flags-core";
import { staticReadiness, type StaticReadiness } from "./readiness";

export interface MarketOverview {
  flags: MarketFlags;
  effective: { enabled: boolean; checkout: boolean; booking: boolean };
  environment: { name: string; production: boolean; productionUnlocked: boolean };
  readiness: StaticReadiness;
}

export async function loadMarketOverview(opts: { fresh?: boolean } = {}): Promise<MarketOverview> {
  if (opts.fresh) clearMarketFlagCache();
  const flags = await getMarketFlags();
  const env = marketEnv();
  return {
    flags,
    effective: {
      enabled: isMarketEnabledFor(flags, env),
      checkout: isCheckoutEnabledFor(flags, env),
      booking: isBookingEnabledFor(flags, env),
    },
    environment: { name: env.vercelEnv ?? "local", production: isProduction(env), productionUnlocked: isProductionUnlocked(env) },
    readiness: staticReadiness(),
  };
}
