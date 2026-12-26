// Simulated Stripe, for the development Preview only (see guards.selectGatewayKind).
// Ids are deterministic (derived from the idempotency key) and every object is
// held in the injected store, which is the database in production code, so a
// second request or a second server instance sees the same objects.
// Pure apart from node:crypto: no database or Stripe imports.
import { createHash } from "crypto";
import { FeesPendingError, MarketError, SimulatedNotFoundError } from "../errors";
import { allocateLargestRemainder } from "../money";
import { MAX_SESSION_SECONDS, MIN_SESSION_SECONDS, assertCheckoutInput } from "./checkout";
import { assertIdempotencyKey, assertSimIds } from "./guards";
import type {
  BalanceTransactionInfo,
  ChargeInfo,
  CheckoutLineItemInfo,
  CheckoutSessionInfo,
  ConnectAccountInfo,
  DisputeEvidence,
  DisputeInfo,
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

export function simId(prefix: string, seed: string): string {
  return prefix + "_sim_" + createHash("sha256").update(prefix + ":" + seed).digest("hex").slice(0, 24);
}

interface StoredTransfer extends TransferInfo {
  reversedCents: number;
}

/** What a simulated checkout keeps. Stored under its session id. */
export interface StoredSession extends CheckoutSessionInfo {
  /** Unix seconds. */
  expiresAt: number;
  lineItems: CheckoutLineItemInfo[];
  /** The key that closed it, so a retry gets the same answer. */
  expiredByKey?: string;
}

/** `takenCents` is what the bank has right now, and `evidence` the draft. */
export interface StoredDispute extends DisputeInfo {
  takenCents: number;
  evidence: DisputeEvidence;
}

/** Only the simulator uses this number. The real fee always comes from Stripe. */
const SIMULATED_DISPUTE_FEE_CENTS = 1_500;

type DisputeMove = "withdraw" | "win" | "lose" | "close_inquiry" | "escalate" | "review";

/** What Stripe does to a dispute, for the simulator. Money moves at the same moment as the status. */
export function simulatedDispute(store: SimStore) {
  const save = (id: string, value: unknown) => store.set(SIM_KEY_PREFIX + id, JSON.stringify(value));
  async function moveMoney(d: StoredDispute, amountCents: number, feeCents: number): Promise<void> {
    const n = (await store.list(SIM_KEY_PREFIX + "txn_sim_")).filter((r) => (JSON.parse(r) as BalanceTransactionInfo).sourceId === d.id).length;
    const id = simId("txn", "dispute:" + d.id + ":" + n);
    await save(id, { id, type: "adjustment", amountCents, feeCents, netCents: amountCents - feeCents, sourceId: d.id, transferGroup: null, paymentIntentId: d.paymentIntentId, transferId: null, chargeId: d.chargeId } satisfies BalanceTransactionInfo);
  }
  async function move(d: StoredDispute, what: DisputeMove): Promise<StoredDispute> {
    const next = { ...d };
    const due = d.evidenceDueAt ?? Math.floor(Date.now() / 1000) + 14 * 86_400;
    if (what === "withdraw" || what === "escalate") {
      Object.assign(next, { status: "needs_response", isChargeRefundable: false, takenCents: d.amountCents, evidenceDueAt: due });
      await moveMoney(d, -d.amountCents, SIMULATED_DISPUTE_FEE_CENTS);
    } else if (what === "win") {
      if (d.takenCents > 0) await moveMoney(d, d.takenCents, 0);
      Object.assign(next, { status: "won", takenCents: 0, evidenceDueAt: null, isChargeRefundable: true });
    } else if (what === "lose") Object.assign(next, { status: "lost", evidenceDueAt: null });
    else if (what === "close_inquiry") Object.assign(next, { status: "warning_closed", evidenceDueAt: null });
    else Object.assign(next, { status: d.status.startsWith("warning_") ? "warning_under_review" : "under_review" });
    await save(d.id, next);
    return next;
  }
  return { move, save: (d: StoredDispute) => save(d.id, d) };
}

/** A null fee is one Stripe hasn't reported yet. */
export type StoredFees = Omit<PaymentIntentFees, "feeCents" | "netCents"> & { feeCents: number | null; netCents: number | null; amountCents?: number };

export function createSimulatedGateway(store: SimStore, audit: SimAudit, now: () => number = Date.now): StripeGateway {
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
  async function balanceEntry(idSeed: string, type: string, amountCents: number, sourceId: string, about: Partial<BalanceTransactionInfo>): Promise<void> {
    const id = simId("txn", idSeed);
    const entry: BalanceTransactionInfo = { id, type, amountCents, feeCents: 0, netCents: amountCents, sourceId, transferGroup: null, paymentIntentId: null, transferId: null, chargeId: null, ...about };
    await save(id, entry);
  }

  /** Like Stripe, an open session ends by itself when its time is up. */
  async function needSession(id: string): Promise<StoredSession> {
    const s = await need<StoredSession>(id);
    return s.status === "open" && now() / 1000 >= s.expiresAt ? { ...s, status: "expired", url: null } : s;
  }
  function sessionInfo({ expiresAt: _expiresAt, lineItems: _lineItems, expiredByKey: _expiredByKey, ...info }: StoredSession): CheckoutSessionInfo {
    return info;
  }

  /** Everything of one kind, oldest id first, cut into pages the way Stripe does. */
  async function page<T extends { id: string }>(prefix: string, keep: (row: T) => boolean, a: { limit?: number; startingAfter?: string }): Promise<{ data: T[]; hasMore: boolean }> {
    const rows = (await store.list(SIM_KEY_PREFIX + prefix)).map((r) => JSON.parse(r) as T).filter(keep).sort((x, y) => (x.id < y.id ? -1 : 1));
    const rest = a.startingAfter ? rows.filter((r) => r.id > a.startingAfter!) : rows;
    const max = a.limit ?? 25;
    return { data: rest.slice(0, max), hasMore: rest.length > max };
  }

  const disputeInfo = ({ takenCents: _taken, evidence: _evidence, ...info }: StoredDispute): DisputeInfo => info;
  const disputes = simulatedDispute(store);

  async function answerable(disputeId: string): Promise<StoredDispute> {
    const d = await need<StoredDispute>(disputeId);
    if (!d.status.endsWith("needs_response")) throw new MarketError("simulated_dispute_closed", "This dispute can't be answered any more.");
    if (d.evidenceDueAt !== null && now() / 1000 > d.evidenceDueAt) throw new MarketError("simulated_dispute_overdue", "The time to answer this dispute is over.");
    return d;
  }

  /** Like Stripe: the same key gets the first reply again, whatever happened since, and can't be used for a different request. */
  async function once(idempotencyKey: string, request: unknown, act: () => Promise<StoredDispute>): Promise<DisputeInfo> {
    assertIdempotencyKey(idempotencyKey);
    const id = simId("idem", idempotencyKey);
    const asked = simId("req", JSON.stringify(request));
    const before = await load<{ asked: string; reply: DisputeInfo }>(id);
    if (before && before.asked !== asked) throw new MarketError("simulated_key_reused", "This idempotency key was already used for a different request.");
    if (before) return before.reply;
    const reply = disputeInfo(await act());
    await save(id, { asked, reply });
    return reply;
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

    async createTransfer({ amountCents, destinationAccountId, sourceTransactionId, transferGroup, metadata, idempotencyKey }) {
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
        metadata: metadata ?? {},
        reversedCents: 0,
      };
      await save(id, transfer);
      await balanceEntry("transfer:" + id, "transfer", -amountCents, id, { transferGroup: transfer.transferGroup });
      await audit("market.simulated.transfer.created", { transferId: id, amountCents, accountId: destinationAccountId });
      return transfer;
    },

    async createTransferReversal({ transferId, amountCents, metadata, idempotencyKey }) {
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
      const reversal: TransferReversalInfo = { id, transferId, amountCents, metadata: metadata ?? {} };
      await save(id, reversal);
      await balanceEntry("reversal:" + id, "transfer_refund", amountCents, id, { transferId });
      await audit("market.simulated.reversal.created", { reversalId: id, transferId, amountCents });
      return reversal;
    },

    async createRefund({ paymentIntentId, amountCents, metadata, idempotencyKey }) {
      assertSimIds([paymentIntentId]);
      assertIdempotencyKey(idempotencyKey);
      const id = simId("re", idempotencyKey);
      const existing = await load<RefundInfo>(id);
      if (existing) return existing;
      const fees = await load<StoredFees>(paymentIntentId);
      const amount = amountCents ?? fees?.amountCents;
      if (amount === undefined) throw new MarketError("simulated_bad_amount", "A simulated refund needs an amount.");
      positive(amount, "Refund amount");
      if (fees?.amountCents !== undefined) {
        const { data } = await page<RefundInfo>("re_sim_", (r) => r.paymentIntentId === paymentIntentId, { limit: 1_000 });
        // The money of one that failed is back with us, so it can be sent again.
        if (data.reduce((sum, r) => sum + (r.status === "failed" ? 0 : r.amountCents), 0) + amount > fees.amountCents) throw new MarketError("simulated_refund_exceeds_charge", "Refunds cannot add up to more than the payment.");
      }
      const { data: disputed } = await page<StoredDispute>("dp_sim_", (d) => d.paymentIntentId === paymentIntentId, { limit: 1_000 });
      // Like Stripe: a disputed payment can't be refunded, and refunding all of one the bank only asked about ends the question.
      if (disputed.some((d) => !d.isChargeRefundable)) throw new MarketError("charge_disputed", "The bank has a dispute open on this payment.");
      for (const d of disputed) if (d.status.startsWith("warning_") && d.status !== "warning_closed" && amount === fees?.amountCents) await disputes.move(d, "close_inquiry");
      const refund: RefundInfo = { id, paymentIntentId, amountCents: amount, status: "succeeded", metadata: metadata ?? {} };
      await save(id, refund);
      await balanceEntry("refund:" + id, "refund", -amount, id, { paymentIntentId });
      await audit("market.simulated.refund.created", { refundId: id, paymentIntentId, amountCents: amount });
      return refund;
    },

    async retrieveCheckoutSession(sessionId) {
      assertSimIds([sessionId]);
      return sessionInfo(await needSession(sessionId));
    },

    async createCheckoutSession(input) {
      assertIdempotencyKey(input.idempotencyKey);
      const totalCents = assertCheckoutInput(input);
      const id = simId("cs", input.idempotencyKey);
      if (await load<StoredSession>(id)) return sessionInfo(await needSession(id));
      const seconds = input.expiresAt - now() / 1000;
      if (seconds < MIN_SESSION_SECONDS || seconds > MAX_SESSION_SECONDS) {
        throw new MarketError("simulated_bad_expiry", "A checkout has to end between 30 minutes and 24 hours from now.");
      }
      // Tax is never simulated. The discount is spread over every line, shipping included, as we expect Stripe to do.
      const discountCents = input.discount?.amountCents ?? 0;
      const subtotals = input.lines.map((l) => l.unitAmountCents * l.quantity);
      const discounts = allocateLargestRemainder(discountCents, subtotals);
      const session: StoredSession = {
        id,
        paymentStatus: "unpaid",
        status: "open",
        amountTotalCents: totalCents - discountCents,
        paymentIntentId: null,
        latestChargeId: null,
        metadata: input.metadata,
        // There is no hosted page to pay on, so the link goes straight to ours.
        url: input.successUrl.replace("{CHECKOUT_SESSION_ID}", id),
        mode: "payment",
        currency: "usd",
        amountTaxCents: 0,
        amountDiscountCents: discountCents,
        shipping: null,
        expiresAt: input.expiresAt,
        lineItems: input.lines.map((l, i) => ({
          id: simId("li", input.idempotencyKey + ":" + i),
          description: l.name,
          quantity: l.quantity,
          amountSubtotalCents: subtotals[i],
          amountDiscountCents: discounts[i],
          amountTaxCents: 0,
          amountTotalCents: subtotals[i] - discounts[i],
          metadata: l.metadata,
        })),
      };
      await save(id, session);
      await audit("market.simulated.checkout.created", { sessionId: id, amountCents: session.amountTotalCents, lineCount: input.lines.length });
      return sessionInfo(session);
    },

    async expireCheckoutSession({ sessionId, idempotencyKey }) {
      assertSimIds([sessionId]);
      assertIdempotencyKey(idempotencyKey);
      const session = await needSession(sessionId);
      if (session.expiredByKey === idempotencyKey) return sessionInfo(session);
      if (session.status !== "open") throw new MarketError("simulated_session_not_open", "Only an open checkout can be closed.");
      const closed: StoredSession = { ...session, status: "expired", url: null, expiredByKey: idempotencyKey };
      await save(sessionId, closed);
      await audit("market.simulated.checkout.expired", { sessionId });
      return sessionInfo(closed);
    },

    async listCheckoutLineItems(sessionId) {
      assertSimIds([sessionId]);
      return (await needSession(sessionId)).lineItems;
    },

    async retrievePaymentIntentFees(paymentIntentId) {
      assertSimIds([paymentIntentId]);
      const { chargeId, feeCents, netCents } = await need<StoredFees>(paymentIntentId);
      if (feeCents === null || netCents === null) throw new FeesPendingError(paymentIntentId);
      return { paymentIntentId, chargeId, feeCents, netCents };
    },

    async retrieveCharge(chargeId) {
      assertSimIds([chargeId]);
      return need<ChargeInfo>(chargeId);
    },

    async listBalanceTransactions({ sourceId, limit, startingAfter } = {}) {
      assertSimIds([sourceId]);
      return page<BalanceTransactionInfo>("txn_sim_", (r) => !sourceId || r.sourceId === sourceId, { limit, startingAfter });
    },

    async listTransfers({ transferGroup, limit, startingAfter } = {}) {
      const { data, hasMore } = await page<StoredTransfer>("tr_sim_", (r) => !transferGroup || r.transferGroup === transferGroup, { limit, startingAfter });
      return { data: data.map(({ reversedCents: _reversed, ...transfer }) => transfer), hasMore };
    },

    async listTransferReversals({ transferId, limit, startingAfter }) {
      assertSimIds([transferId]);
      return page<TransferReversalInfo>("trr_sim_", (r) => r.transferId === transferId, { limit, startingAfter });
    },

    async retrieveDispute(disputeId) {
      assertSimIds([disputeId]);
      return disputeInfo(await need<StoredDispute>(disputeId));
    },

    async listDisputes({ limit, startingAfter } = {}) {
      const { data, hasMore } = await page<StoredDispute>("dp_sim_", () => true, { limit, startingAfter });
      return { data: data.map(disputeInfo), hasMore };
    },

    async saveDisputeEvidence({ disputeId, evidence, idempotencyKey }) {
      assertSimIds([disputeId]);
      return once(idempotencyKey, ["save", disputeId, evidence], async () => {
        const d = { ...(await answerable(disputeId)), evidence };
        await disputes.save(d);
        await audit("market.simulated.dispute.evidence_saved", { disputeId, submit: false });
        return d;
      });
    },

    async submitDisputeEvidence({ disputeId, evidence, idempotencyKey }) {
      assertSimIds([disputeId]);
      return once(idempotencyKey, ["submit", disputeId, evidence], async () => {
        const before = await answerable(disputeId);
        const d = { ...before, evidence, submissionCount: before.submissionCount + 1 };
        await disputes.save(d);
        await audit("market.simulated.dispute.submitted", { disputeId, submit: true });
        // The words Stripe's own test mode looks for. Without one of them the bank is still thinking about it.
        const text = evidence.uncategorized_text ?? "";
        const what = text.includes("winning_evidence") ? (d.status.startsWith("warning_") ? "close_inquiry" : "win") : text.includes("losing_evidence") ? "lose" : text.includes("escalate_inquiry_evidence") ? "escalate" : "review";
        return disputes.move(d, what);
      });
    },

    async closeDispute({ disputeId, idempotencyKey }) {
      assertSimIds([disputeId]);
      return once(idempotencyKey, ["close", disputeId], async () => {
        const d = await need<StoredDispute>(disputeId);
        if (d.status === "lost") return d;
        await answerable(disputeId);
        await audit("market.simulated.dispute.closed", { disputeId });
        return disputes.move(d, "lose");
      });
    },

    async retrieveBalanceTransactionsForDispute(disputeId) {
      assertSimIds([disputeId]);
      return (await page<BalanceTransactionInfo>("txn_sim_", (r) => r.sourceId === disputeId, { limit: 1_000 })).data;
    },

    async listRefunds({ paymentIntentId, limit, startingAfter }) {
      assertSimIds([paymentIntentId]);
      return page<RefundInfo>("re_sim_", (r) => r.paymentIntentId === paymentIntentId, { limit, startingAfter });
    },
  };
}
