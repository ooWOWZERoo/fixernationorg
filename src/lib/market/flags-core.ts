// Marketplace flag rules. Pure: no imports. flags.ts adds the database read.

export const FLAG_KEYS = ["market.enabled", "market.stripeMode", "market.automaticTax", "market.checkoutEnabled", "market.bookingEnabled"] as const;
export type MarketFlagKey = (typeof FLAG_KEYS)[number];
export type StripeMode = "simulated" | "test";

export interface MarketEnv {
  vercelEnv?: string | null;
  prodUnlock?: string | null;
}

/** The stored settings, before the production lock is applied. */
export interface MarketFlags {
  enabled: boolean;
  stripeMode: StripeMode;
  automaticTax: boolean;
  checkoutEnabled: boolean;
  bookingEnabled: boolean;
}

export const FLAG_CACHE_TTL_MS = 30_000;

export function isProduction(env: MarketEnv): boolean {
  return env.vercelEnv === "production";
}

/** Everything is off until a row says "1". Simulated is the default only in Preview. */
export function parseFlagRows(rows: { key: string; value: string }[], env: MarketEnv): MarketFlags {
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const on = (key: MarketFlagKey) => map.get(key) === "1";
  const mode = map.get("market.stripeMode");
  const stripeMode: StripeMode = mode === "simulated" || mode === "test" ? mode : env.vercelEnv === "preview" ? "simulated" : "test";
  return {
    enabled: on("market.enabled"),
    stripeMode,
    automaticTax: on("market.automaticTax"),
    checkoutEnabled: on("market.checkoutEnabled"),
    bookingEnabled: on("market.bookingEnabled"),
  };
}

/** The second lock: a Setting row alone can never expose the market on production. */
export function isProductionUnlocked(env: MarketEnv): boolean {
  return !isProduction(env) || env.prodUnlock === "1";
}

export function isMarketEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  return flags.enabled && isProductionUnlocked(env);
}

/** Production also refuses checkout until automatic tax is on. */
export function isCheckoutEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  if (!isMarketEnabledFor(flags, env) || !flags.checkoutEnabled) return false;
  return !isProduction(env) || flags.automaticTax;
}

export function isBookingEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  return isMarketEnabledFor(flags, env) && flags.bookingEnabled;
}

/** Returns an error message if the change must be refused, otherwise null. */
export function refuseFlagChange(key: MarketFlagKey, value: string, current: MarketFlags, env: MarketEnv): string | null {
  if (key === "market.stripeMode") {
    if (value !== "simulated" && value !== "test") return "Stripe mode must be simulated or test.";
    if (value === "simulated" && isProduction(env)) return "Simulated mode is not allowed in production.";
    return null;
  }
  if (value !== "0" && value !== "1") return "That setting must be on or off.";
  if (key === "market.checkoutEnabled" && value === "1" && isProduction(env) && !current.automaticTax) {
    return "Checkout cannot be turned on in production until automatic tax is on.";
  }
  return null;
}

/** Small time-boxed cache so the loader is called at most once per ttl. */
export function createCachedLoader<T>(load: () => Promise<T>, ttlMs: number, now: () => number = Date.now) {
  let entry: { at: number; value: T } | null = null;
  return {
    async get(): Promise<T> {
      const t = now();
      if (entry && t - entry.at < ttlMs) return entry.value;
      const value = await load();
      entry = { at: t, value };
      return value;
    },
    clear(): void {
      entry = null;
    },
  };
}
