// Real Stripe. getStripe() already refuses live keys in Preview. Every method
// refuses simulated ids and passes an idempotency key.
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { assertIdempotencyKey, assertLiveIds, toConnectError } from "./guards";
import type { ConnectAccountInfo, CreatedRange, StripeGateway, TransferInfo } from "./types";

function accountInfo(a: Stripe.Account): ConnectAccountInfo {
  return {
    id: a.id,
    detailsSubmitted: !!a.details_submitted,
    chargesEnabled: !!a.charges_enabled,
    payoutsEnabled: !!a.payouts_enabled,
    transfersActive: a.capabilities?.transfers === "active",
    requirementsDue: a.requirements?.currently_due ?? [],
    disabledReason: a.requirements?.disabled_reason ?? null,
  };
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function transferInfo(t: Stripe.Transfer): TransferInfo {
  return {
    id: t.id,
    amountCents: t.amount,
    destinationAccountId: idOf(t.destination) ?? "",
    sourceTransactionId: idOf(t.source_transaction),
    transferGroup: t.transfer_group ?? null,
  };
}

function createdFilter({ createdFrom, createdTo }: CreatedRange): { created?: Stripe.RangeQueryParam } {
  if (createdFrom === undefined && createdTo === undefined) return {};
  return { created: { ...(createdFrom !== undefined ? { gte: createdFrom } : {}), ...(createdTo !== undefined ? { lt: createdTo } : {}) } };
}

export function createLiveGateway(stripe: Stripe = getStripe()): StripeGateway {
  return {
    kind: "live",

    async createConnectAccount({ sellerId, email, idempotencyKey }) {
      assertIdempotencyKey(idempotencyKey);
      try {
        const account = await stripe.accounts.create(
          {
            type: "express",
            country: "US",
            ...(email ? { email } : {}),
            capabilities: { transfers: { requested: true } },
            settings: { payouts: { debit_negative_balances: true } },
            metadata: { marketSellerId: sellerId },
          },
          { idempotencyKey },
        );
        return accountInfo(account);
      } catch (err) {
        throw toConnectError(err);
      }
    },

    async createAccountLink({ accountId, refreshUrl, returnUrl, idempotencyKey }) {
      assertLiveIds([accountId]);
      assertIdempotencyKey(idempotencyKey);
      try {
        const link = await stripe.accountLinks.create(
          { account: accountId, refresh_url: refreshUrl, return_url: returnUrl, type: "account_onboarding" },
          { idempotencyKey },
        );
        return { url: link.url, expiresAt: link.expires_at };
      } catch (err) {
        throw toConnectError(err);
      }
    },

    async retrieveAccount(accountId) {
      assertLiveIds([accountId]);
      try {
        return accountInfo(await stripe.accounts.retrieve(accountId));
      } catch (err) {
        throw toConnectError(err);
      }
    },

    async createTransfer({ amountCents, destinationAccountId, sourceTransactionId, transferGroup, metadata, idempotencyKey }) {
      assertLiveIds([destinationAccountId, sourceTransactionId]);
      assertIdempotencyKey(idempotencyKey);
      const t = await stripe.transfers.create(
        {
          amount: amountCents,
          currency: "usd",
          destination: destinationAccountId,
          ...(sourceTransactionId ? { source_transaction: sourceTransactionId } : {}),
          ...(transferGroup ? { transfer_group: transferGroup } : {}),
          ...(metadata ? { metadata } : {}),
        },
        { idempotencyKey },
      );
      return {
        id: t.id,
        amountCents: t.amount,
        destinationAccountId: idOf(t.destination) ?? destinationAccountId,
        sourceTransactionId: idOf(t.source_transaction) ?? null,
        transferGroup: t.transfer_group ?? null,
      };
    },

    async createTransferReversal({ transferId, amountCents, metadata, idempotencyKey }) {
      assertLiveIds([transferId]);
      assertIdempotencyKey(idempotencyKey);
      const r = await stripe.transfers.createReversal(
        transferId,
        { amount: amountCents, ...(metadata ? { metadata } : {}) },
        { idempotencyKey },
      );
      return { id: r.id, transferId, amountCents: r.amount };
    },

    async createRefund({ paymentIntentId, amountCents, metadata, idempotencyKey }) {
      assertLiveIds([paymentIntentId]);
      assertIdempotencyKey(idempotencyKey);
      const r = await stripe.refunds.create(
        { payment_intent: paymentIntentId, ...(amountCents !== undefined ? { amount: amountCents } : {}), ...(metadata ? { metadata } : {}) },
        { idempotencyKey },
      );
      return { id: r.id, paymentIntentId, amountCents: r.amount, status: r.status ?? "unknown" };
    },

    async retrieveCheckoutSession(sessionId) {
      assertLiveIds([sessionId]);
      const s = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["payment_intent"] });
      const pi = typeof s.payment_intent === "object" && s.payment_intent ? s.payment_intent : null;
      return {
        id: s.id,
        paymentStatus: s.payment_status,
        status: s.status,
        amountTotalCents: s.amount_total,
        paymentIntentId: idOf(s.payment_intent),
        latestChargeId: pi ? idOf(pi.latest_charge) : null,
        metadata: (s.metadata ?? {}) as Record<string, string>,
      };
    },

    async retrievePaymentIntentFees(paymentIntentId) {
      assertLiveIds([paymentIntentId]);
      const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge.balance_transaction"] });
      const charge = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
      const bt = charge && typeof charge.balance_transaction === "object" && charge.balance_transaction ? charge.balance_transaction : null;
      if (!charge || !bt) throw new Error("Stripe has not settled fees for this payment yet.");
      return { paymentIntentId, chargeId: charge.id, feeCents: bt.fee, netCents: bt.net };
    },

    async listBalanceTransactions({ sourceId, limit, startingAfter, ...range } = {}) {
      assertLiveIds([sourceId]);
      const list = await stripe.balanceTransactions.list({
        limit: limit ?? 25,
        ...(sourceId ? { source: sourceId } : {}),
        ...(startingAfter ? { starting_after: startingAfter } : {}),
        ...createdFilter(range),
      });
      return {
        data: list.data.map((b) => ({ id: b.id, type: b.type, amountCents: b.amount, feeCents: b.fee, netCents: b.net, sourceId: idOf(b.source) })),
        hasMore: list.has_more,
      };
    },

    async listTransfers({ transferGroup, limit, startingAfter, ...range } = {}) {
      const list = await stripe.transfers.list({
        limit: limit ?? 25,
        ...(transferGroup ? { transfer_group: transferGroup } : {}),
        ...(startingAfter ? { starting_after: startingAfter } : {}),
        ...createdFilter(range),
      });
      return { data: list.data.map(transferInfo), hasMore: list.has_more };
    },
  };
}
