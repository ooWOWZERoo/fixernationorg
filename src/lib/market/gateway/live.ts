// Real Stripe. getStripe() already refuses live keys in Preview. Every method
// refuses simulated ids and passes an idempotency key.
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { FeesPendingError, MarketError } from "../errors";
import { MAX_CHECKOUT_LINES, assertCheckoutInput } from "./checkout";
import { assertIdempotencyKey, assertLiveIds, toConnectError } from "./guards";
import type { BalanceTransactionInfo, CheckoutSessionInfo, ConnectAccountInfo, CreatedRange, DisputeInfo, StripeGateway, TransferInfo } from "./types";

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
    metadata: t.metadata ?? {},
  };
}

function sessionInfo(s: Stripe.Checkout.Session): CheckoutSessionInfo {
  const pi = typeof s.payment_intent === "object" && s.payment_intent ? s.payment_intent : null;
  const ship = s.shipping_details;
  const a = ship?.address;
  return {
    id: s.id,
    paymentStatus: s.payment_status,
    status: s.status,
    amountTotalCents: s.amount_total,
    paymentIntentId: idOf(s.payment_intent),
    latestChargeId: pi ? idOf(pi.latest_charge) : null,
    metadata: (s.metadata ?? {}) as Record<string, string>,
    url: s.url,
    mode: s.mode,
    currency: s.currency,
    amountTaxCents: s.total_details?.amount_tax ?? null,
    amountDiscountCents: s.total_details?.amount_discount ?? null,
    shipping: ship
      ? {
          name: ship.name ?? null,
          address: a ? { line1: a.line1, line2: a.line2, city: a.city, state: a.state, postalCode: a.postal_code, country: a.country } : null,
        }
      : null,
  };
}

/** The source comes back whole, so nothing has to be looked up to know which order it belongs to. */
function balanceInfo(b: Stripe.BalanceTransaction): BalanceTransactionInfo {
  const src = (b.source && typeof b.source === "object" ? b.source : {}) as { object?: string; transfer_group?: string | null; payment_intent?: string | { id: string } | null; transfer?: string | { id: string } | null; charge?: string | { id: string } | null };
  return {
    id: b.id, type: b.type, amountCents: b.amount, feeCents: b.fee, netCents: b.net, sourceId: idOf(b.source),
    transferGroup: src.transfer_group ?? null,
    paymentIntentId: idOf(src.payment_intent),
    transferId: src.object === "transfer_reversal" ? idOf(src.transfer) : null,
    chargeId: src.object === "refund" || src.object === "dispute" ? idOf(src.charge) : null,
  };
}

function disputeInfo(d: Stripe.Dispute): DisputeInfo {
  return {
    id: d.id, chargeId: idOf(d.charge), paymentIntentId: idOf(d.payment_intent), amountCents: d.amount, reason: d.reason, status: d.status,
    isChargeRefundable: d.is_charge_refundable, evidenceDueAt: d.evidence_details?.due_by ?? null, submissionCount: d.evidence_details?.submission_count ?? 0,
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
      return transferInfo(t);
    },

    async createTransferReversal({ transferId, amountCents, metadata, idempotencyKey }) {
      assertLiveIds([transferId]);
      assertIdempotencyKey(idempotencyKey);
      const r = await stripe.transfers.createReversal(
        transferId,
        { amount: amountCents, ...(metadata ? { metadata } : {}) },
        { idempotencyKey },
      );
      return { id: r.id, transferId, amountCents: r.amount, metadata: r.metadata ?? {} };
    },

    async createRefund({ paymentIntentId, amountCents, metadata, idempotencyKey }) {
      assertLiveIds([paymentIntentId]);
      assertIdempotencyKey(idempotencyKey);
      const r = await stripe.refunds.create(
        { payment_intent: paymentIntentId, ...(amountCents !== undefined ? { amount: amountCents } : {}), ...(metadata ? { metadata } : {}) },
        { idempotencyKey },
      );
      return { id: r.id, paymentIntentId, amountCents: r.amount, status: r.status ?? "unknown", metadata: r.metadata ?? {} };
    },

    async retrieveCheckoutSession(sessionId) {
      assertLiveIds([sessionId]);
      return sessionInfo(await stripe.checkout.sessions.retrieve(sessionId, { expand: ["payment_intent"] }));
    },

    async createCheckoutSession(input) {
      assertIdempotencyKey(input.idempotencyKey);
      assertCheckoutInput(input);
      const s = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          // Cards only: a payment that can fail days later would leave sellers already paid.
          payment_method_types: ["card"],
          // Prices stay in US dollars, whatever the account's default.
          adaptive_pricing: { enabled: false },
          line_items: input.lines.map((l) => ({
            quantity: l.quantity,
            price_data: {
              currency: "usd",
              unit_amount: l.unitAmountCents,
              tax_behavior: "exclusive" as const,
              product_data: { name: l.name, metadata: l.metadata, ...(l.taxCode ? { tax_code: l.taxCode } : {}) },
            },
          })),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          expires_at: input.expiresAt,
          metadata: input.metadata,
          payment_intent_data: { transfer_group: input.transferGroup },
          ...(input.customerEmail ? { customer_email: input.customerEmail } : {}),
          ...(input.collectShippingAddress ? { shipping_address_collection: { allowed_countries: ["US" as const] } } : {}),
          ...(input.automaticTax ? { automatic_tax: { enabled: true } } : {}),
          ...(input.discount ? { discounts: [{ coupon: input.discount.couponId }] } : {}),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return sessionInfo(s);
    },

    async expireCheckoutSession({ sessionId, idempotencyKey }) {
      assertLiveIds([sessionId]);
      assertIdempotencyKey(idempotencyKey);
      return sessionInfo(await stripe.checkout.sessions.expire(sessionId, {}, { idempotencyKey }));
    },

    async listCheckoutLineItems(sessionId) {
      assertLiveIds([sessionId]);
      const list = await stripe.checkout.sessions.listLineItems(sessionId, { limit: MAX_CHECKOUT_LINES, expand: ["data.price.product"] });
      // One page holds everything we can create. Never settle an order from part of it.
      if (list.has_more) throw new MarketError("checkout_lines_incomplete", "This checkout has more lines than expected.");
      return list.data.map((li) => {
        const product = li.price?.product;
        return {
          id: li.id,
          description: li.description,
          quantity: li.quantity ?? 0,
          amountSubtotalCents: li.amount_subtotal,
          amountDiscountCents: li.amount_discount,
          amountTaxCents: li.amount_tax,
          amountTotalCents: li.amount_total,
          metadata: product && typeof product === "object" && !product.deleted ? product.metadata : {},
        };
      });
    },

    async retrievePaymentIntentFees(paymentIntentId) {
      assertLiveIds([paymentIntentId]);
      const pi = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge.balance_transaction"] });
      const charge = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
      const bt = charge && typeof charge.balance_transaction === "object" && charge.balance_transaction ? charge.balance_transaction : null;
      if (!charge) throw new MarketError("payment_not_charged", "There's no charge on this payment yet.");
      if (!bt) throw new FeesPendingError(paymentIntentId);
      return { paymentIntentId, chargeId: charge.id, feeCents: bt.fee, netCents: bt.net };
    },

    async retrieveCharge(chargeId) {
      assertLiveIds([chargeId]);
      const c = await stripe.charges.retrieve(chargeId);
      return { id: c.id, paymentIntentId: idOf(c.payment_intent), transferGroup: c.transfer_group ?? null };
    },

    async listBalanceTransactions({ sourceId, limit, startingAfter, ...range } = {}) {
      assertLiveIds([sourceId]);
      const list = await stripe.balanceTransactions.list({
        limit: limit ?? 25,
        ...(sourceId ? { source: sourceId } : {}),
        ...(startingAfter ? { starting_after: startingAfter } : {}),
        ...createdFilter(range),
        expand: ["data.source"],
      });
      return { data: list.data.map(balanceInfo), hasMore: list.has_more };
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

    async listTransferReversals({ transferId, limit, startingAfter }) {
      assertLiveIds([transferId]);
      const list = await stripe.transfers.listReversals(transferId, { limit: limit ?? 25, ...(startingAfter ? { starting_after: startingAfter } : {}) });
      return { data: list.data.map((r) => ({ id: r.id, transferId, amountCents: r.amount, metadata: r.metadata ?? {} })), hasMore: list.has_more };
    },

    async retrieveDispute(disputeId) {
      assertLiveIds([disputeId]);
      return disputeInfo(await stripe.disputes.retrieve(disputeId));
    },

    async listDisputes({ limit, startingAfter, ...range } = {}) {
      const list = await stripe.disputes.list({ limit: limit ?? 25, ...(startingAfter ? { starting_after: startingAfter } : {}), ...createdFilter(range) });
      return { data: list.data.map(disputeInfo), hasMore: list.has_more };
    },

    async saveDisputeEvidence({ disputeId, evidence, idempotencyKey }) {
      assertLiveIds([disputeId]);
      assertIdempotencyKey(idempotencyKey);
      // Stripe submits unless it's told not to, and a dispute can only be answered once.
      return disputeInfo(await stripe.disputes.update(disputeId, { evidence, submit: false }, { idempotencyKey }));
    },

    async submitDisputeEvidence({ disputeId, evidence, idempotencyKey }) {
      assertLiveIds([disputeId]);
      assertIdempotencyKey(idempotencyKey);
      return disputeInfo(await stripe.disputes.update(disputeId, { evidence, submit: true }, { idempotencyKey }));
    },

    async closeDispute({ disputeId, idempotencyKey }) {
      assertLiveIds([disputeId]);
      assertIdempotencyKey(idempotencyKey);
      return disputeInfo(await stripe.disputes.close(disputeId, {}, { idempotencyKey }));
    },

    async retrieveBalanceTransactionsForDispute(disputeId) {
      assertLiveIds([disputeId]);
      const list = await stripe.balanceTransactions.list({ source: disputeId, limit: 100, expand: ["data.source"] });
      // One dispute moves money a handful of times. Never keep books from part of it.
      if (list.has_more) throw new MarketError("dispute_transactions_incomplete", "This dispute has more balance transactions than expected.");
      return list.data.map(balanceInfo);
    },

    async listRefunds({ paymentIntentId, limit, startingAfter }) {
      assertLiveIds([paymentIntentId]);
      const list = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: limit ?? 25, ...(startingAfter ? { starting_after: startingAfter } : {}) });
      return { data: list.data.map((r) => ({ id: r.id, paymentIntentId, amountCents: r.amount, status: r.status ?? "unknown", metadata: r.metadata ?? {} })), hasMore: list.has_more };
    },
  };
}
