import { clearMarketFlagCache, getMarketFlags, marketEnv, type MarketFlags } from "./flags";
import { environmentName, isBookingEnabledFor, isCheckoutEnabledFor, isLiveModeAllowed, isMarketEnabledFor, isProduction, isProductionUnlocked, rehearsalState, type RehearsalState } from "./flags-core";
import { staticReadiness, type StaticReadiness } from "./readiness";

export interface MarketOverview {
  flags: MarketFlags;
  effective: { enabled: boolean; checkout: boolean; booking: boolean; rehearsal: RehearsalState };
  environment: { name: string; production: boolean; productionUnlocked: boolean; liveModeAllowed: boolean };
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
      rehearsal: rehearsalState(flags, env),
    },
    environment: { name: environmentName(env), production: isProduction(env), productionUnlocked: isProductionUnlocked(env), liveModeAllowed: isLiveModeAllowed(env) },
    readiness: staticReadiness(),
  };
}
