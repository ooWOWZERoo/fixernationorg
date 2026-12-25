// Checks shared by the live and simulated checkout. Pure: imports only errors and types.
import { MarketError } from "../errors";
import type { CreateCheckoutSessionInput } from "./types";

/** Stripe's limit for one session. */
export const MAX_CHECKOUT_LINES = 100;
/** Stripe refuses a session that ends sooner than 30 minutes or later than 24 hours from now. */
export const MIN_SESSION_SECONDS = 30 * 60;
export const MAX_SESSION_SECONDS = 24 * 60 * 60;

const bad = (message: string) => new MarketError("checkout_input_invalid", message);

/**
 * When a session should end, in Unix seconds. The extra minute is there because
 * exactly 30 minutes can be under Stripe's minimum by the time it arrives.
 */
export function checkoutExpiresAt(now: Date, reservationMinutes: number): number {
  const seconds = reservationMinutes * 60 + 60;
  if (!Number.isSafeInteger(seconds) || seconds < MIN_SESSION_SECONDS + 60 || seconds > MAX_SESSION_SECONDS) {
    throw new RangeError("a checkout has to last between 30 minutes and 24 hours");
  }
  return Math.floor(now.getTime() / 1000) + seconds;
}

/**
 * Refuses a request Stripe would refuse, or one that would leave nothing to
 * charge. The end time isn't compared with the clock here: a retry with the same
 * idempotency key must get the first session back, however late it comes.
 * Returns the total before discount and tax.
 */
export function assertCheckoutInput(input: CreateCheckoutSessionInput): number {
  if (input.lines.length === 0 || input.lines.length > MAX_CHECKOUT_LINES) throw bad("A checkout needs between 1 and " + MAX_CHECKOUT_LINES + " lines.");
  if (!Number.isSafeInteger(input.expiresAt)) throw bad("The checkout end time must be in whole seconds.");
  let total = 0;
  for (const l of input.lines) {
    if (!l.name.trim()) throw bad("Every checkout line needs a name.");
    if (!Number.isSafeInteger(l.unitAmountCents) || l.unitAmountCents < 0) throw bad("Checkout amounts must be whole cents, zero or more.");
    if (!Number.isSafeInteger(l.quantity) || l.quantity < 1) throw bad("Checkout quantities must be whole numbers above zero.");
    total += l.unitAmountCents * l.quantity;
  }
  const discount = input.discount?.amountCents ?? 0;
  if (!Number.isSafeInteger(discount) || discount < 0) throw bad("The discount must be whole cents, zero or more.");
  if (!Number.isSafeInteger(total) || total > 100_000_000) throw bad("The checkout total is too large.");
  if (total - discount <= 0) throw bad("The checkout total has to be more than zero.");
  return total;
}
