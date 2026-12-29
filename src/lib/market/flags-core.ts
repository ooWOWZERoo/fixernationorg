// Marketplace flag rules. Pure: no imports. flags.ts adds the database read.

export const FLAG_KEYS = ["market.enabled", "market.stripeMode", "market.automaticTax", "market.checkoutEnabled", "market.bookingEnabled", "market.payoutsPaused", "market.headerLink", "market.rehearsal"] as const;
export type MarketFlagKey = (typeof FLAG_KEYS)[number];
/** On production these can only be turned on once all six launch gate items are signed there. */
export const GATED_FLAGS: readonly MarketFlagKey[] = ["market.checkoutEnabled", "market.bookingEnabled", "market.headerLink"];
export type StripeMode = "simulated" | "test" | "live";
/** Stops payouts and reserve releases. Changed on the Payouts page only, because it needs a reason. */
export const PAYOUTS_PAUSED_KEY = "market.payoutsPaused" satisfies MarketFlagKey;
/** Anything but a clear "off" is paused: when in doubt, no money leaves. */
export const isPausedValue = (value: string | null | undefined): boolean => value !== null && value !== undefined && value !== "0";

const STRIPE_MODES: readonly string[] = ["simulated", "test", "live"] satisfies StripeMode[];

/** Every marketplace row in Setting, including simulated Stripe data. The general settings API refuses to write these. */
export function isMarketSettingKey(key: string): boolean {
  return key.trim().toLowerCase().startsWith("market.");
}

export interface MarketEnv {
  vercelEnv?: string | null;
  /** True when this runs on Vercel at all, whatever it says about which site it is. */
  onVercel?: boolean;
  prodUnlock?: string | null;
}

/** The stored settings, before the production lock is applied. */
export interface MarketFlags {
  enabled: boolean;
  stripeMode: StripeMode;
  automaticTax: boolean;
  checkoutEnabled: boolean;
  bookingEnabled: boolean;
  /** For display. Anything that moves money asks arePayoutsPaused(), which isn't cached. */
  payoutsPaused: boolean;
  headerLink: boolean;
  /** Checkout for the listed buyers and sellers only, while checkout itself is off. */
  rehearsal: boolean;
}

export const FLAG_CACHE_TTL_MS = 30_000;

/** The name evidence is filed under. A row from one site never counts on another. */
export const environmentName = (env: MarketEnv): string => (isProduction(env) ? "production" : env.vercelEnv || "local");

const OTHER_SITES: readonly string[] = ["preview", "development"];

/** Everything counts as production unless it's exactly Preview or development, or doesn't run on Vercel. A missing or misspelled name must never open a lock. */
export function isProduction(env: MarketEnv): boolean {
  if (OTHER_SITES.includes(env.vercelEnv ?? "")) return false;
  return !!env.vercelEnv || env.onVercel === true;
}

/** Everything is off until a row says "1". Simulated is the default only in Preview. */
export function parseFlagRows(rows: { key: string; value: string }[], env: MarketEnv): MarketFlags {
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const on = (key: MarketFlagKey) => map.get(key) === "1";
  const mode = map.get("market.stripeMode");
  const stripeMode: StripeMode = STRIPE_MODES.includes(mode ?? "") ? (mode as StripeMode) : env.vercelEnv === "preview" ? "simulated" : "test";
  return {
    enabled: on("market.enabled"),
    stripeMode,
    automaticTax: on("market.automaticTax"),
    checkoutEnabled: on("market.checkoutEnabled"),
    bookingEnabled: on("market.bookingEnabled"),
    payoutsPaused: isPausedValue(map.get(PAYOUTS_PAUSED_KEY)),
    headerLink: on("market.headerLink"),
    rehearsal: on("market.rehearsal"),
  };
}

/** The second lock: a Setting row alone can never expose the market on production. */
export function isProductionUnlocked(env: MarketEnv): boolean {
  return !isProduction(env) || env.prodUnlock === "1";
}

/** Live mode needs production and the unlock. The exact name, because here a site we aren't sure about has to be refused. */
export function isLiveModeAllowed(env: MarketEnv): boolean {
  return env.vercelEnv === "production" && env.prodUnlock === "1";
}

export function isMarketEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  return flags.enabled && isProductionUnlocked(env);
}

/** Production also refuses checkout until automatic tax is on. */
export function isCheckoutEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  if (!isMarketEnabledFor(flags, env) || !flags.checkoutEnabled) return false;
  return !isProduction(env) || flags.automaticTax;
}

/**
 * True while only the listed buyers and sellers can check out. Production checks everything again that
 * turning it on needed, because any of it can be changed afterwards.
 */
export function isRehearsalActiveFor(flags: MarketFlags, env: MarketEnv): boolean {
  if (!isMarketEnabledFor(flags, env) || !flags.rehearsal || flags.checkoutEnabled) return false;
  return !isProduction(env) || (isLiveModeAllowed(env) && flags.stripeMode === "live" && flags.automaticTax);
}

/** "unused": checkout is on, so the switch does nothing. "blocked": it's on, but something it needs isn't. */
export type RehearsalState = "off" | "active" | "unused" | "blocked";
export function rehearsalState(flags: MarketFlags, env: MarketEnv): RehearsalState {
  if (!flags.rehearsal) return "off";
  if (flags.checkoutEnabled) return "unused";
  return isRehearsalActiveFor(flags, env) ? "active" : "blocked";
}

export function isBookingEnabledFor(flags: MarketFlags, env: MarketEnv): boolean {
  return isMarketEnabledFor(flags, env) && flags.bookingEnabled;
}

/** The link in the site header, the sitemap entries and letting search engines in all follow this. */
export function isHeaderLinkFor(flags: MarketFlags, env: MarketEnv): boolean {
  return isMarketEnabledFor(flags, env) && flags.headerLink;
}

/** True when this change needs the launch gate. Turning something off never does. */
export function needsLaunchGate(key: MarketFlagKey, value: string, env: MarketEnv): boolean {
  return isProduction(env) && value !== "0" && GATED_FLAGS.includes(key);
}

/** How many are on each rehearsal list. */
export interface RehearsalCounts {
  buyers: number;
  sellers: number;
}

/** Rehearsal moves real money before the launch gate is signed, so production asks for all of this first. */
function refuseRehearsal(current: MarketFlags, env: MarketEnv, lists: RehearsalCounts | undefined): string | null {
  if (!isProduction(env)) return null;
  if (current.checkoutEnabled) return "Checkout is already on, so there's nothing to rehearse.";
  if (!isLiveModeAllowed(env)) return "Rehearsal can't be turned on until the marketplace has been unlocked on the production site.";
  if (!current.enabled) return "Turn the marketplace on before you start the rehearsal.";
  if (current.stripeMode !== "live") return "Switch Stripe to live mode before you start the rehearsal.";
  if (!current.automaticTax) return "Turn automatic tax on before you start the rehearsal.";
  if (!lists?.buyers) return "Add at least one rehearsal buyer first.";
  if (!lists.sellers) return "Add at least one rehearsal seller first.";
  return null;
}

/**
 * Returns an error message if the change must be refused, otherwise null. `unsigned` is the launch
 * gate items not signed on this site. Leaving it out counts as nothing signed, and leaving `lists`
 * out counts as empty.
 */
export function refuseFlagChange(key: MarketFlagKey, value: string, current: MarketFlags, env: MarketEnv, unsigned?: readonly number[], lists?: RehearsalCounts): string | null {
  if (key === "market.stripeMode") {
    if (!STRIPE_MODES.includes(value)) return "Stripe mode must be simulated, test or live.";
    if (value === "live" && !isLiveModeAllowed(env)) return "Live mode only works on the production site, and only once the marketplace has been unlocked there.";
    if (value === "simulated" && isProduction(env)) return "Simulated mode is not allowed in production.";
    return null;
  }
  if (key === PAYOUTS_PAUSED_KEY) return "Pause or restart payouts on the Payouts page, where you can say why.";
  if (value !== "0" && value !== "1") return "That setting must be on or off.";
  if (key === "market.rehearsal" && value === "1") return refuseRehearsal(current, env, lists);
  if (key === "market.checkoutEnabled" && value === "1" && isProduction(env) && !current.automaticTax) {
    return "Checkout cannot be turned on in production until automatic tax is on.";
  }
  if (needsLaunchGate(key, value, env) && (unsigned === undefined || unsigned.length > 0)) {
    return "This can't be turned on in production until all six launch gate items are signed here." + (unsigned?.length ? " Still missing: " + unsigned.join(", ") + "." : "");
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
