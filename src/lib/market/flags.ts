import { db } from "@/lib/db";
import {
  FLAG_CACHE_TTL_MS,
  FLAG_KEYS,
  createCachedLoader,
  isBookingEnabledFor,
  isCheckoutEnabledFor,
  isHeaderLinkFor,
  isMarketEnabledFor,
  isProductionUnlocked,
  parseFlagRows,
  type MarketEnv,
  type MarketFlagKey,
  type MarketFlags,
} from "./flags-core";

export { FLAG_KEYS, type MarketFlagKey, type MarketFlags };

export function marketEnv(): MarketEnv {
  return { vercelEnv: process.env.VERCEL_ENV ?? null, onVercel: !!process.env.VERCEL, prodUnlock: process.env.FNO_MARKET_PROD_UNLOCK ?? null };
}

async function loadFlags(): Promise<MarketFlags> {
  const rows = await db.setting.findMany({ where: { key: { in: [...FLAG_KEYS] } }, select: { key: true, value: true } });
  return parseFlagRows(rows, marketEnv());
}

const cache = createCachedLoader(loadFlags, FLAG_CACHE_TTL_MS);

export function clearMarketFlagCache(): void {
  cache.clear();
}

/** Stored settings (30 second cache). If the database cannot be read, everything is off. */
export async function getMarketFlags(): Promise<MarketFlags> {
  try {
    return await cache.get();
  } catch (err) {
    console.error("[market] could not read flags, treating the marketplace as off:", err instanceof Error ? err.message : "unknown error");
    return parseFlagRows([], marketEnv());
  }
}

export async function isMarketEnabled(): Promise<boolean> {
  return isMarketEnabledFor(await getMarketFlags(), marketEnv());
}

export async function isCheckoutEnabled(): Promise<boolean> {
  return isCheckoutEnabledFor(await getMarketFlags(), marketEnv());
}

export async function isBookingEnabled(): Promise<boolean> {
  return isBookingEnabledFor(await getMarketFlags(), marketEnv());
}

/** Whether the site may point visitors and search engines at the marketplace. Off by default. */
export async function isMarketLinkShown(): Promise<boolean> {
  return isHeaderLinkFor(await getMarketFlags(), marketEnv());
}

export { isProductionUnlocked };
