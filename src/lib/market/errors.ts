// Typed errors for Fixer Market. Pure: no imports.

export class MarketError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Stripe Connect has not been switched on for this Stripe account. */
export class ConnectNotEnabledError extends MarketError {
  constructor(message = "Stripe Connect is not enabled on this Stripe account.") {
    super("connect_not_enabled", message);
  }
}

/** The simulated gateway was requested somewhere it is never allowed. */
export class SimulatedGatewayForbiddenError extends MarketError {
  constructor(reason: string) {
    super("simulated_gateway_forbidden", "The simulated Stripe gateway is not allowed here: " + reason);
  }
}

/** The configured Stripe key does not fit market.stripeMode. The message never includes the key. */
export class StripeKeyModeError extends MarketError {
  constructor(message: string) {
    super("stripe_key_mode", message);
  }
}

/** A simulated id reached the live gateway, or a real id reached the simulated one. */
export class GatewayIdMismatchError extends MarketError {
  constructor(message: string) {
    super("gateway_id_mismatch", message);
  }
}

export class IdempotencyKeyError extends MarketError {
  constructor(message: string) {
    super("idempotency_key_invalid", message);
  }
}

/** A simulated object was asked for but was never created. */
export class SimulatedNotFoundError extends MarketError {
  constructor(id: string) {
    super("simulated_not_found", "No simulated record for " + id + ".");
  }
}

/**
 * The payment went through but Stripe hasn't worked out its fee yet, which can
 * take up to an hour. Normal, not a failure: try again later.
 */
export class FeesPendingError extends MarketError {
  constructor(paymentIntentId: string) {
    super("fees_pending", "Stripe hasn't reported its fee for " + paymentIntentId + " yet.");
  }
}

export class MarketDisabledError extends MarketError {
  constructor() {
    super("market_disabled", "The marketplace is not enabled.");
  }
}

/** No GLOBAL terms row is in effect. Fees are never guessed. */
export class TermsNotConfiguredError extends MarketError {
  constructor() {
    super("terms_not_configured", "No global commercial terms are in effect.");
  }
}

/** A marketplace change was refused. `status` is the HTTP status to send. */
export class MarketRuleError extends MarketError {
  readonly status: number;
  constructor(code: string, message: string, status = 409) {
    super(code, message);
    this.status = status;
  }
}

/** A refusal whose message was written for the buyer. Anything else a checkout throws is logged and hidden. */
export class BuyerError extends MarketRuleError {}
