// The only way Fixer Market talks to Stripe. Plain types, no SDK types, so the
// live and simulated gateways are interchangeable.

export interface ConnectAccountInfo {
  id: string;
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  transfersActive: boolean;
  requirementsDue: string[];
  disabledReason: string | null;
}

export interface TransferInfo {
  id: string;
  amountCents: number;
  destinationAccountId: string;
  sourceTransactionId: string | null;
  transferGroup: string | null;
  /** Our own ids. Stripe forgets idempotency keys after a day, so this is how an old transfer is found again. */
  metadata: Record<string, string>;
}

export interface TransferReversalInfo {
  id: string;
  transferId: string;
  amountCents: number;
  metadata: Record<string, string>;
}

export interface RefundInfo {
  id: string;
  paymentIntentId: string;
  amountCents: number;
  /** pending, requires_action, succeeded, failed or canceled. */
  status: string;
  metadata: Record<string, string>;
}

export interface CheckoutSessionInfo {
  id: string;
  paymentStatus: string;
  status: string | null;
  amountTotalCents: number | null;
  paymentIntentId: string | null;
  latestChargeId: string | null;
  metadata: Record<string, string>;
  /** Where the buyer pays. Null once the session is no longer open. */
  url: string | null;
  mode: string;
  currency: string | null;
  /** Null when Stripe hasn't worked out the totals. */
  amountTaxCents: number | null;
  amountDiscountCents: number | null;
  /** What the buyer typed at checkout. Personal details: never log or audit this. */
  shipping: CheckoutShipping | null;
}

export interface CheckoutShipping {
  name: string | null;
  address: { line1: string | null; line2: string | null; city: string | null; state: string | null; postalCode: string | null; country: string | null } | null;
}

/** One order line, or one seller's shipping. Metadata comes back from listCheckoutLineItems, so put our id in it. */
export interface CheckoutLineInput {
  name: string;
  unitAmountCents: number;
  quantity: number;
  taxCode?: string | null;
  metadata: Record<string, string>;
}

export interface CreateCheckoutSessionInput {
  lines: CheckoutLineInput[];
  customerEmail?: string | null;
  successUrl: string;
  cancelUrl: string;
  /** Unix seconds, from checkoutExpiresAt(). */
  expiresAt: number;
  transferGroup: string;
  metadata: Record<string, string>;
  collectShippingAddress: boolean;
  automaticTax: boolean;
  /** Stripe works out the real discount from the coupon. amountCents is what we expect, and is what the simulated gateway applies. */
  discount?: { couponId: string; amountCents: number } | null;
  idempotencyKey: string;
}

export interface CheckoutLineItemInfo {
  id: string;
  description: string | null;
  quantity: number;
  amountSubtotalCents: number;
  amountDiscountCents: number;
  amountTaxCents: number;
  amountTotalCents: number;
  /** As given in CheckoutLineInput. */
  metadata: Record<string, string>;
}

export interface PaymentIntentFees {
  paymentIntentId: string;
  chargeId: string | null;
  feeCents: number;
  netCents: number;
}

/** Disputes and refunds name only the charge, so this is how one is traced to an order. */
export interface ChargeInfo {
  id: string;
  paymentIntentId: string | null;
  transferGroup: string | null;
}

export interface BalanceTransactionInfo {
  id: string;
  type: string;
  amountCents: number;
  feeCents: number;
  netCents: number;
  /** The charge, refund, transfer or reversal behind it. */
  sourceId: string | null;
  /** What the source says it belongs to: a charge or transfer has a group, a refund or dispute a payment, a reversal a transfer. */
  transferGroup: string | null;
  paymentIntentId: string | null;
  transferId: string | null;
  /** The charge a refund or dispute is about. */
  chargeId: string | null;
}

export interface DisputeInfo {
  id: string;
  chargeId: string | null;
  paymentIntentId: string | null;
  amountCents: number;
  reason: string;
  /** Text, because Stripe adds new ones. warning_* is an inquiry: no money has been taken yet. */
  status: string;
  /** Stripe's own answer to whether the payment can still be refunded. */
  isChargeRefundable: boolean;
  /** Unix seconds. Null when Stripe wants no answer. */
  evidenceDueAt: number | null;
  /** How often evidence was sent to the bank. A saved draft doesn't count. */
  submissionCount: number;
}

/** The text fields of Stripe's dispute evidence that we fill in. Files are added in the Stripe Dashboard. */
export const EVIDENCE_FIELDS = [
  "customer_name", "customer_email_address", "customer_purchase_ip", "product_description", "shipping_address", "shipping_carrier", "shipping_date", "shipping_tracking_number",
  "service_date", "refund_policy_disclosure", "uncategorized_text",
] as const;
export type EvidenceField = (typeof EVIDENCE_FIELDS)[number];
export type DisputeEvidence = Partial<Record<EvidenceField, string>>;

export interface CreatedRange {
  createdFrom?: number;
  createdTo?: number;
}

export interface StripeGateway {
  readonly kind: "live" | "simulated";
  createConnectAccount(input: { sellerId: string; email?: string | null; idempotencyKey: string }): Promise<ConnectAccountInfo>;
  createAccountLink(input: { accountId: string; refreshUrl: string; returnUrl: string; idempotencyKey: string }): Promise<{ url: string; expiresAt: number }>;
  retrieveAccount(accountId: string): Promise<ConnectAccountInfo>;
  createTransfer(input: {
    amountCents: number;
    destinationAccountId: string;
    sourceTransactionId?: string | null;
    transferGroup?: string | null;
    metadata?: Record<string, string>;
    idempotencyKey: string;
  }): Promise<TransferInfo>;
  createTransferReversal(input: { transferId: string; amountCents: number; metadata?: Record<string, string>; idempotencyKey: string }): Promise<TransferReversalInfo>;
  createRefund(input: { paymentIntentId: string; amountCents?: number; metadata?: Record<string, string>; idempotencyKey: string }): Promise<RefundInfo>;
  retrieveCheckoutSession(sessionId: string): Promise<CheckoutSessionInfo>;
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionInfo>;
  /** Only an open session can be closed. Throws when it has been paid or has already ended. */
  expireCheckoutSession(input: { sessionId: string; idempotencyKey: string }): Promise<CheckoutSessionInfo>;
  /** Every line of the session, in the order given. */
  listCheckoutLineItems(sessionId: string): Promise<CheckoutLineItemInfo[]>;
  /** Throws FeesPendingError while Stripe hasn't reported the fee. */
  retrievePaymentIntentFees(paymentIntentId: string): Promise<PaymentIntentFees>;
  retrieveCharge(chargeId: string): Promise<ChargeInfo>;
  /** createdFrom (included) and createdTo (not included) are Unix seconds. The simulated gateway keeps no dates and ignores them. */
  listBalanceTransactions(input?: { sourceId?: string; limit?: number; startingAfter?: string } & CreatedRange): Promise<{ data: BalanceTransactionInfo[]; hasMore: boolean }>;
  listTransfers(input?: { transferGroup?: string; limit?: number; startingAfter?: string } & CreatedRange): Promise<{ data: TransferInfo[]; hasMore: boolean }>;
  listTransferReversals(input: { transferId: string; limit?: number; startingAfter?: string }): Promise<{ data: TransferReversalInfo[]; hasMore: boolean }>;
  retrieveDispute(disputeId: string): Promise<DisputeInfo>;
  /** Every dispute on the whole Stripe account, books and memberships included. */
  listDisputes(input?: { limit?: number; startingAfter?: string } & CreatedRange): Promise<{ data: DisputeInfo[]; hasMore: boolean }>;
  /** Saves a draft at Stripe. The bank doesn't see it: this always sends submit: false. */
  saveDisputeEvidence(input: { disputeId: string; evidence: DisputeEvidence; idempotencyKey: string }): Promise<DisputeInfo>;
  /** Sends the evidence to the bank with submit: true. It can only be done once and can't be undone. */
  submitDisputeEvidence(input: { disputeId: string; evidence: DisputeEvidence; idempotencyKey: string }): Promise<DisputeInfo>;
  /** Accepts the loss. It can't be undone. */
  closeDispute(input: { disputeId: string; idempotencyKey: string }): Promise<DisputeInfo>;
  /** Everything the dispute took from our balance or put back, fees included. */
  retrieveBalanceTransactionsForDispute(disputeId: string): Promise<BalanceTransactionInfo[]>;
  listRefunds(input: { paymentIntentId: string; limit?: number; startingAfter?: string }): Promise<{ data: RefundInfo[]; hasMore: boolean }>;
}
