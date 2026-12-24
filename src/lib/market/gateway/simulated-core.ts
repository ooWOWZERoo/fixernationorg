// Simulated Stripe, for the development Preview only (see guards.selectGatewayKind).
// Ids are deterministic (derived from the idempotency key) and every object is
// held in the injected store, which is the database in production code, so a
// second request or a second server instance sees the same objects.
// Pure apart from node:crypto: no database or Stripe imports.
import { createHash } from "crypto";
import { MarketError, SimulatedNotFoundError } from "../errors";
import { assertIdempotencyKey, assertSimIds } from "./guards";
import type {
  BalanceTransactionInfo,
  CheckoutSessionInfo,
  ConnectAccountInfo,
  PaymentIntentFees,
  RefundInfo,
  StripeGateway,
  TransferInfo,
  TransferReversalInfo,
} from "./types";

export interface SimStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

export type SimAudit = (action: string, metadata: Record<string, unknown>) => Promise<void>;

export const SIM_KEY_PREFIX = "market.sim.";

function simId(prefix: string, seed: string): string {
  return prefix + "_sim_" + createHash("sha256").update(prefix + ":" + seed).digest("hex").slice(0, 24);
}

interface StoredTransfer extends TransferInfo {
  reversedCents: number;
}

export function createSimulatedGateway(store: SimStore, audit: SimAudit): StripeGateway {
  async function load<T>(id: string): Promise<T | null> {
    const raw = await store.get(SIM_KEY_PREFIX + id);
    return raw ? (JSON.parse(raw) as T) : null;
  }
  async function save(id: string, value: unknown): Promise<void> {
    await store.set(SIM_KEY_PREFIX + id, JSON.stringify(value));
  }
  async function need<T>(id: string): Promise<T> {
    const v = await load<T>(id);
    if (!v) throw new SimulatedNotFoundError(id);
    return v;
  }
  function positive(amountCents: number, name: string): void {
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 100_000_000) {
      throw new MarketError("simulated_bad_amount", name + " must be a whole number of cents above zero.");
    }
  }
  async function balanceEntry(idSeed: string, type: string, amountCents: number, sourceId: string): Promise<void> {
    const id = simId("txn", idSeed);
    const entry: BalanceTransactionInfo = { id, type, amountCents, feeCents: 0, netCents: amountCents, sourceId };
    await save(id, entry);
  }

  return {
    kind: "simulated",

    async createConnectAccount({ sellerId, idempotencyKey }) {
      assertIdempotencyKey(idempotencyKey);
      const id = simId("acct", idempotencyKey);
      const existing = await load<ConnectAccountInfo>(id);
      if (existing) return existing;
      const account: ConnectAccountInfo = {
        id,
        detailsSubmitted: false,
        chargesEnabled: false,
        payoutsEnabled: false,
        transfersActive: false,
        requirementsDue: ["external_account", "individual.verification.document"],
        disabledReason: "requirements.past_due",
      };
      await save(id, account);
      await audit("market.simulated.account.created", { sellerId, accountId: id });
      return account;
    },

    async createAccountLink({ accountId, returnUrl, idempotencyKey }) {
      assertSimIds([accountId]);
      assertIdempotencyKey(idempotencyKey);
      const account = await need<ConnectAccountInfo>(accountId);
      // Hosted onboarding cannot be simulated, so the link completes it straight away.
      const done: ConnectAccountInfo = { ...account, detailsSubmitted: true, chargesEnabled: true, payoutsEnabled: true, transfersActive: true, requirementsDue: [], disabledReason: null };
      await save(accountId, done);
      await audit("market.simulated.account.onboarded", { accountId });
      return { url: returnUrl, expiresAt: Math.floor(Date.now() / 1000) + 300 };
    },

    async retrieveAccount(accountId) {
      assertSimIds([accountId]);
      return need<ConnectAccountInfo>(accountId);
    },

    async createTransfer({ amountCents, destinationAccountId, sourceTransactionId, transferGroup, idempotencyKey }) {
      assertSimIds([destinationAccountId, sourceTransactionId]);
      assertIdempotencyKey(idempotencyKey);
      positive(amountCents, "Transfer amount");
      const id = simId("tr", idempotencyKey);
      const existing = await load<StoredTransfer>(id);
      if (existing) return existing;
      const account = await need<ConnectAccountInfo>(destinationAccountId);
      if (!account.transfersActive) throw new MarketError("simulated_account_inactive", "The simulated account cannot receive transfers yet.");
      const transfer: StoredTransfer = {
        id,
        amountCents,
        destinationAccountId,
        sourceTransactionId: sourceTransactionId ?? null,
        transferGroup: transferGroup ?? null,
        reversedCents: 0,
      };
      await save(id, transfer);
      await balanceEntry("transfer:" + id, "transfer", -amountCents, id);
      await audit("market.simulated.transfer.created", { transferId: id, amountCents, accountId: destinationAccountId });
      return transfer;
    },

    async createTransferReversal({ transferId, amountCents, idempotencyKey }) {
      assertSimIds([transferId]);
      assertIdempotencyKey(idempotencyKey);
      positive(amountCents, "Reversal amount");
      const id = simId("trr", idempotencyKey);
      const existing = await load<TransferReversalInfo>(id);
      if (existing) return existing;
      const transfer = await need<StoredTransfer>(transferId);
      if (transfer.reversedCents + amountCents > transfer.amountCents) {
        throw new MarketError("simulated_reversal_exceeds_transfer", "Reversals cannot add up to more than the transfer.");
      }
      await save(transferId, { ...transfer, reversedCents: transfer.reversedCents + amountCents });
      const reversal: TransferReversalInfo = { id, transferId, amountCents };
      await save(id, reversal);
      await balanceEntry("reversal:" + id, "transfer_reversal", amountCents, id);
      await audit("market.simulated.reversal.created", { reversalId: id, transferId, amountCents });
      return reversal;
    },

    async createRefund({ paymentIntentId, amountCents, idempotencyKey }) {
      assertSimIds([paymentIntentId]);
      assertIdempotencyKey(idempotencyKey);
      const id = simId("re", idempotencyKey);
      const existing = await load<RefundInfo>(id);
      if (existing) return existing;
      const fees = await load<PaymentIntentFees & { amountCents?: number }>(paymentIntentId);
      const amount = amountCents ?? fees?.amountCents;
      if (amount === undefined) throw new MarketError("simulated_bad_amount", "A simulated refund needs an amount.");
      positive(amount, "Refund amount");
      const refund: RefundInfo = { id, paymentIntentId, amountCents: amount, status: "succeeded" };
      await save(id, refund);
      await balanceEntry("refund:" + id, "refund", -amount, id);
      await audit("market.simulated.refund.created", { refundId: id, paymentIntentId, amountCents: amount });
      return refund;
    },

    async retrieveCheckoutSession(sessionId) {
      assertSimIds([sessionId]);
      return need<CheckoutSessionInfo>(sessionId);
    },

    async retrievePaymentIntentFees(paymentIntentId) {
      assertSimIds([paymentIntentId]);
      return need<PaymentIntentFees>(paymentIntentId);
    },

    async listBalanceTransactions({ sourceId, limit } = {}) {
      assertSimIds([sourceId]);
      const rows = (await store.list(SIM_KEY_PREFIX + "txn_sim_")).map((r) => JSON.parse(r) as BalanceTransactionInfo);
      const filtered = rows.filter((r) => !sourceId || r.sourceId === sourceId).sort((a, b) => (a.id < b.id ? -1 : 1));
      const max = limit ?? 25;
      return { data: filtered.slice(0, max), hasMore: filtered.length > max };
    },

    async listTransfers({ transferGroup, limit } = {}) {
      const rows = (await store.list(SIM_KEY_PREFIX + "tr_sim_")).map((r) => JSON.parse(r) as StoredTransfer);
      const filtered = rows.filter((r) => !transferGroup || r.transferGroup === transferGroup).sort((a, b) => (a.id < b.id ? -1 : 1));
      const max = limit ?? 25;
      const data = filtered.slice(0, max).map(({ reversedCents: _reversed, ...transfer }) => transfer);
      return { data, hasMore: filtered.length > max };
    },
  };
}
