// Turns anything that goes wrong with Stripe setup into a message a seller can
// read. Raw Stripe errors never pass through. Pure apart from the typed errors.
import { ConnectNotEnabledError, MarketError, MarketRuleError, StripeKeyModeError } from "./errors";

export interface ConnectProblem {
  status: number;
  code: string;
  message: string;
}

export const CONNECT_NOT_ENABLED_MESSAGE = "Stripe Connect is not turned on for this account yet.";

export function connectProblem(err: unknown): ConnectProblem {
  if (err instanceof ConnectNotEnabledError) return { status: 409, code: err.code, message: CONNECT_NOT_ENABLED_MESSAGE };
  if (err instanceof StripeKeyModeError) return { status: 503, code: err.code, message: "Stripe isn't set up for the marketplace on this site yet." };
  if (err instanceof MarketRuleError) return { status: err.status, code: err.code, message: err.message };
  return { status: 502, code: "stripe_unavailable", message: "We couldn't reach Stripe just now. Try again in a few minutes." };
}

/** For the server log: what kind of error it was, never its message. */
export function errorKind(err: unknown): string {
  const e = (err && typeof err === "object" ? err : {}) as { name?: unknown; type?: unknown; code?: unknown };
  return [e.type ?? e.name, e.code].filter((v): v is string => typeof v === "string").join(" ") || "unknown";
}

/**
 * True when Stripe (or our own checks before it) turned a request down, so nothing
 * moved. False for anything unclear, such as a timeout: the money may have moved,
 * and it has to be looked up before it's tried again.
 */
export function isRefusal(err: unknown): boolean {
  if (err instanceof MarketError) return true;
  const e = (err && typeof err === "object" ? err : {}) as { type?: unknown; code?: unknown; statusCode?: unknown };
  if (e.type !== "StripeInvalidRequestError" && e.type !== "StripeCardError") return false;
  // The same request is still being worked on somewhere else.
  return e.statusCode !== 409 && e.statusCode !== 429 && e.code !== "idempotency_key_in_use" && e.code !== "lock_timeout";
}

/** Why Stripe refused, for admins. Never Stripe's own message. */
export function refusalText(err: unknown): string {
  const { code } = (err && typeof err === "object" ? err : {}) as { code?: unknown };
  if (code === "balance_insufficient" || code === "insufficient_funds") return "There wasn't enough money available in the Stripe balance.";
  return "Stripe said no (" + (typeof code === "string" ? code : errorKind(err)) + ").";
}
