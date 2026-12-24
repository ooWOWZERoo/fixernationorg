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
}

export interface TransferReversalInfo {
  id: string;
  transferId: string;
  amountCents: number;
}

export interface RefundInfo {
  id: string;
  paymentIntentId: string;
  amountCents: number;
  status: string;
}

export interface CheckoutSessionInfo {
  id: string;
  paymentStatus: string;
  status: string | null;
  amountTotalCents: number | null;
  paymentIntentId: string | null;
  latestChargeId: string | null;
  metadata: Record<string, string>;
}

export interface PaymentIntentFees {
  paymentIntentId: string;
  chargeId: string | null;
  feeCents: number;
  netCents: number;
}

export interface BalanceTransactionInfo {
  id: string;
  type: string;
  amountCents: number;
  feeCents: number;
  netCents: number;
  sourceId: string | null;
}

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
  retrievePaymentIntentFees(paymentIntentId: string): Promise<PaymentIntentFees>;
  /** createdFrom (included) and createdTo (not included) are Unix seconds. The simulated gateway keeps no dates and ignores them. */
  listBalanceTransactions(input?: { sourceId?: string; limit?: number; startingAfter?: string } & CreatedRange): Promise<{ data: BalanceTransactionInfo[]; hasMore: boolean }>;
  listTransfers(input?: { transferGroup?: string; limit?: number; startingAfter?: string } & CreatedRange): Promise<{ data: TransferInfo[]; hasMore: boolean }>;
}
