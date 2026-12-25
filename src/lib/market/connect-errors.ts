// Turns anything that goes wrong with Stripe setup into a message a seller can
// read. Raw Stripe errors never pass through. Pure apart from the typed errors.
import { ConnectNotEnabledError, MarketRuleError, StripeKeyModeError } from "./errors";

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
