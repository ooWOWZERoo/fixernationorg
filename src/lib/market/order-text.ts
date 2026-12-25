// Words for orders and payments. Pure, so pages and tests can both use it.
import type { MarketOrderStatus, PayoutHoldReason, SubOrderStatus } from "@prisma/client";
import type { AccrualBlockReason } from "./commission";
import type { HandlingState } from "./fulfilment-core";

export const buyerOrderPath = (orderId: string) => "/account/market-orders/" + encodeURIComponent(orderId);
export const sellerOrderPath = (subOrderId: string) => "/account/seller/orders/" + encodeURIComponent(subOrderId);
export const adminOrderPath = (orderId: string) => "/admin/market/orders/" + encodeURIComponent(orderId);

export interface StatusText {
  tone: "action" | "watch" | "ok" | "neutral";
  text: string;
}

const ORDER: Record<MarketOrderStatus, StatusText> = {
  PENDING: { tone: "watch", text: "Waiting for payment" },
  PAID: { tone: "ok", text: "Paid" },
  CANCELED: { tone: "neutral", text: "Canceled" },
  EXPIRED: { tone: "neutral", text: "Ended without payment" },
  REFUNDED: { tone: "neutral", text: "Refunded" },
  PARTIALLY_REFUNDED: { tone: "neutral", text: "Partly refunded" },
};

/** Starts the review note on an order whose payment we got but couldn't match. The pages look for it, so don't reword it without them. */
export const UNRECORDED_PAYMENT = "Stripe took a payment for this order, but it doesn't match, so the order isn't marked as paid.";

/** `late` is an order that was paid after it had ended. `checking` is one we were paid for but couldn't match. */
export const orderStatusText = (status: MarketOrderStatus, late: boolean, checking = false): StatusText =>
  late ? { tone: "action", text: "Paid too late" } : checking ? { tone: "watch", text: "Checking your payment" } : ORDER[status];

const PART: Record<SubOrderStatus, StatusText> = {
  PENDING: { tone: "watch", text: "Waiting for payment" },
  PAID: { tone: "ok", text: "Order received" },
  ACCEPTED: { tone: "ok", text: "Getting it ready" },
  SHIPPED: { tone: "ok", text: "On its way" },
  DELIVERED: { tone: "ok", text: "Delivered" },
  COMPLETED: { tone: "ok", text: "Complete" },
  CANCELED: { tone: "neutral", text: "Canceled" },
  REFUNDED: { tone: "neutral", text: "Refunded" },
};
export const partStatusText = (status: SubOrderStatus): StatusText => PART[status];

const SELLER_PART: Record<SubOrderStatus, StatusText> = {
  PENDING: { tone: "watch", text: "Waiting for payment" },
  PAID: { tone: "action", text: "Ready to ship" },
  ACCEPTED: { tone: "watch", text: "Accepted" },
  SHIPPED: { tone: "ok", text: "Shipped" },
  DELIVERED: { tone: "ok", text: "Delivered" },
  COMPLETED: { tone: "ok", text: "Complete" },
  CANCELED: { tone: "neutral", text: "Canceled" },
  REFUNDED: { tone: "neutral", text: "Refunded" },
};
/** What the seller sees. The buyer's words for the same status are in partStatusText. */
export const sellerPartStatusText = (status: SubOrderStatus): StatusText => SELLER_PART[status];

export const HANDLING_TEXT: Record<Exclude<HandlingState, "none" | "ok">, StatusText> = {
  due_soon: { tone: "watch", text: "Ship soon" },
  late: { tone: "action", text: "Past your handling time" },
};

export const DELIVERED_BY_TEXT = {
  BUYER: "The buyer confirmed it arrived.",
  AUTO: "It was marked delivered automatically after the usual wait since it shipped.",
  ADMIN: "Our team marked it as delivered.",
} as const;

export const HOLD_TEXT: Record<PayoutHoldReason, string> = { MANUAL: "Held by an admin", CHARGEBACK: "Payment disputed", SELLER_REVIEW: "Needs a review" };

const NO_COMMISSION: Record<AccrualBlockReason, string> = {
  SELLER_OWNER: "The code is the seller's own",
  SELLER_MEMBER: "The code belongs to the seller's team",
  SHARED_PAYOUT_ACCOUNT: "The code's owner shares the seller's payout account",
  SELF_REFERRAL: "The buyer used their own code",
  NO_RULE: "The code's owner has no Marketplace rule",
  RULE_NOT_PERCENTAGE: "The Marketplace rule is a flat amount",
  AFFILIATE_NOT_ACTIVE: "The code's owner isn't an active affiliate",
};
/** Why a line paid no commission. */
export const noCommissionText = (reason: string): string => (NO_COMMISSION as Record<string, string>)[reason] ?? reason;

/** What an admin sees about one payment. */
export function paymentText(p: { status: string; processingFeeCents: number | null }): StatusText {
  if (p.status === "PAID") return p.processingFeeCents === null ? { tone: "watch", text: "Paid, fee pending" } : { tone: "ok", text: "Paid" };
  if (p.status === "OPEN") return { tone: "watch", text: "Not paid yet" };
  return { tone: "neutral", text: p.status === "EXPIRED" ? "Ended" : "Canceled" };
}

/** order:<id>:pay:<paymentId> and friends, in words. */
export function journalText(journalId: string): string {
  if (journalId.includes(":processing:")) return "Processing fee";
  if (journalId.includes(":commission")) return "Commission";
  if (journalId.includes(":pay:")) return "Payment";
  return "Other";
}

const EMAIL: Record<string, string> = { BUYER_ORDER_PAID: "Order confirmation to the buyer", SELLER_NEW_ORDER: "New order email to a seller", BUYER_ORDER_SHIPPED: "Shipping email to the buyer" };
export const emailText = (kind: string): string => EMAIL[kind] ?? kind;
