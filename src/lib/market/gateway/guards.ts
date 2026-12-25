// Gateway selection and id guards. Pure: no imports so the production lock can
// be unit tested with a mocked environment. The simulated gateway is only ever
// allowed on the development Preview, in simulated mode, without a live key.
import { ConnectNotEnabledError, GatewayIdMismatchError, IdempotencyKeyError, SimulatedGatewayForbiddenError, StripeKeyModeError } from "../errors";

export interface GatewayEnv {
  vercelEnv?: string | null;
  gitBranch?: string | null;
  stripeKey?: string | null;
  stripeMode?: string | null;
  /** FNO_MARKET_PROD_UNLOCK. Live mode needs it. */
  prodUnlock?: string | null;
}

export type GatewayKind = "live" | "simulated";

export type StripeKeyMode = "missing" | "test" | "live" | "unrecognized";

export function stripeKeyMode(key: string | null | undefined): StripeKeyMode {
  if (!key) return "missing";
  if (/^(sk|rk)_test_/.test(key)) return "test";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  return "unrecognized";
}

/**
 * The key has to fit the mode, so a live key can never be used by accident.
 * "live" is the gateway kind for the real Stripe API, in test or live mode.
 * Throws StripeKeyModeError on a mismatch and SimulatedGatewayForbiddenError
 * when simulated mode is asked for in the wrong place.
 */
export function selectGatewayKind(env: GatewayEnv): GatewayKind {
  if (env.stripeMode !== "simulated") {
    const key = stripeKeyMode(env.stripeKey);
    if (env.stripeMode === "live") {
      if (env.vercelEnv !== "production" || env.prodUnlock !== "1") throw new StripeKeyModeError("The marketplace is in live mode, which only works on the unlocked production site.");
      if (key !== "live") throw new StripeKeyModeError("The marketplace is in live mode, but the Stripe key isn't a live key.");
      return "live";
    }
    if (key === "live") throw new StripeKeyModeError("The marketplace is in test mode, but the Stripe key is a live key.");
    if (key !== "test") throw new StripeKeyModeError("The marketplace is in test mode, but there's no Stripe test key.");
    return "live";
  }
  if (env.vercelEnv !== "preview") throw new SimulatedGatewayForbiddenError("it only runs on a Vercel Preview");
  if (env.gitBranch !== "development") throw new SimulatedGatewayForbiddenError("it only runs on the development branch");
  const mode = stripeKeyMode(env.stripeKey);
  if (mode !== "missing" && mode !== "test") throw new SimulatedGatewayForbiddenError("a non-test Stripe key is configured");
  return "simulated";
}

/** Every order's transfer group starts with this, so a charge or transfer on the shared Stripe account can be recognised as ours. */
export const OUR_TRANSFER_GROUP = "mkt_";

const SIM_ID = /^[a-z]{2,4}_sim_[A-Za-z0-9]+$/;

export function isSimId(id: string): boolean {
  return SIM_ID.test(id);
}

/** Ids a caller passes into the live gateway must be real Stripe ids. */
export function assertLiveIds(ids: (string | null | undefined)[]): void {
  for (const id of ids) {
    if (id && id.includes("_sim_")) throw new GatewayIdMismatchError("The live Stripe gateway will not accept a simulated id.");
  }
}

/** Ids a caller passes into the simulated gateway must be simulated ids. */
export function assertSimIds(ids: (string | null | undefined)[]): void {
  for (const id of ids) {
    if (id && !isSimId(id)) throw new GatewayIdMismatchError("The simulated Stripe gateway will not accept a real Stripe id.");
  }
}

const IDEMPOTENCY_KEY = /^mkt-[a-z][a-z0-9]*-[A-Za-z0-9_]+(?:-\d+)?$/;

/** Format: mkt-<kind>-<id>[-n]. Keys are at most 255 characters (Stripe's limit). */
export function assertIdempotencyKey(key: string): string {
  if (typeof key !== "string" || key.length > 255 || !IDEMPOTENCY_KEY.test(key)) {
    throw new IdempotencyKeyError("Idempotency key must look like mkt-<kind>-<id>[-n].");
  }
  return key;
}

/** Builds a key in that format. Hyphens separate the parts, so any inside the id become underscores. */
export function idempotencyKeyFor(kind: string, id: string, n?: number): string {
  return assertIdempotencyKey("mkt-" + kind + "-" + id.replace(/-/g, "_") + (n === undefined ? "" : "-" + n));
}

/** True for the Stripe errors that mean Connect has not been signed up for. */
export function isConnectNotEnabled(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown };
  const message = typeof e.message === "string" ? e.message : "";
  return /signed up for connect/i.test(message) || (e.code === "resource_missing" && /connect/i.test(message));
}

export function toConnectError(err: unknown): unknown {
  return isConnectNotEnabled(err) ? new ConnectNotEnabledError() : err;
}
