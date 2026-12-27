// Words for orders and payments. Pure, so pages and tests can both use it.
import type { MarketOrderStatus, PayoutHoldReason, SubOrderStatus } from "@prisma/client";
import { noticeKindText } from "./booking-notice";
import type { AccrualBlockReason } from "./commission";
import type { HandlingState } from "./fulfilment-core";
import type { PartResult, SweepReport } from "./payout";
import type { WaitReason } from "./payout-views";
import type { RefundResult } from "./refund";
import type { SellerWait } from "./seller-money";
import { formatCents } from "./terms-form";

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

/** The review note on a booking whose balance never came. Has no payout hold, so holds.ts keeps it by name. */
export const UNPAID_BALANCE_NOTE = "The buyer didn't pay the balance of this booking in time. The seller keeps the deposit, less our share of the fee, and is paid after the usual wait.";

/** The hold on a booking whose balance came in after it was closed. */
export const LATE_BALANCE_REF = "balance-late";
/** A refunded part is never paid out, so a late balance on it can only go back to the buyer. */
export const isRefundOnly = (partStatus: SubOrderStatus, refId: string): boolean => partStatus === "REFUNDED" && refId === LATE_BALANCE_REF;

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

export const HOLD_TEXT: Record<PayoutHoldReason, string> = { MANUAL: "Held by an admin", CHARGEBACK: "Payment disputed", SELLER_REVIEW: "Needs a review", CASE: "Buyer opened a case", FRAUD_WARNING: "Fraud warning on the payment" };

/** Why a seller's money is on hold, in words for them. Admin notes stay with admins. */
export const SELLER_HOLD_TEXT: Record<PayoutHoldReason, string> = {
  MANUAL: "Our team put this payout on hold.",
  CHARGEBACK: "The buyer's bank opened a dispute about this payment.",
  SELLER_REVIEW: "We're reviewing this order.",
  CASE: "The buyer reported a problem with this order.",
  FRAUD_WARNING: "The buyer's payment needs another check.",
};

/** When money that's still owed goes out. A date, if there is one, is shown next to it. */
export const SELLER_WAIT_TEXT: Record<SellerWait, string> = {
  not_delivered: "The payout wait starts once this order is delivered.",
  on_hold: "It can go out once the hold is lifted and your payout wait is over.",
  waiting: "It goes out with the first weekly payout after your payout wait ends.",
  seller_suspended: "It waits until your seller account is active again.",
  closed_suspended: "Your seller account was suspended when it closed, so we haven't sent this. Contact us about it.",
  stripe_not_ready: "It waits until your Stripe setup is finished.",
  paused: "We've paused payouts to all sellers for now. It goes out once we start them again.",
  next_payout: "It goes out with the next weekly payout.",
};

export const SELLER_RESERVE_TEXT = "We keep part of a new seller's earnings for a while, in case of refunds or bank disputes. What's left of it goes out with the first weekly payout after this date.";

/** Before the first payout, when some of it may be kept back. The amount can still change with refunds or the card fee. */
export const sellerReserveEstimateText = (r: { cents: number; releaseDays: number }): string =>
  "About " + formatCents(r.cents) + " of this may go into a reserve first. We do that with part of a new seller's earnings, in case of refunds or bank disputes. What's left of it is released " + count(r.releaseDays, "day", "days") + " after your payout wait ends.";

/** Shown before a review hold is released, and sent back when somebody tries it without confirming. */
export const REVIEW_RELEASE_WARNING = "Once this is released, the seller can be paid in full, even if part of the order was already refunded in the Stripe Dashboard. We don't take that refund off their payout.";

/** The Stripe or refund id a hold is about. Our own labels, and the amount after a charge id, aren't for reading. */
export const holdRefText = (refId: string): string | null => (/^(ch|dp|du|re|mrf|issfr)_/.test(refId) ? refId.split(":")[0] : null);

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

/** How long the reason for a hold, release or refund is. requireNote() in holds.ts checks it. */
export const MIN_NOTE = 5;
export const MAX_NOTE = 500;

/** The ledger accounts, in words. */
export const ACCOUNT_TEXT: Record<string, string> = {
  PLATFORM_CASH: "Platform cash",
  SELLER_PAYABLE: "Owed to sellers",
  PLATFORM_REVENUE: "Platform revenue",
  COMMISSION_PAYABLE: "Owed in commission",
  TAX_PAYABLE: "Sales tax owed",
  PROCESSING_EXPENSE: "Processing costs",
  DISCOUNT_EXPENSE: "Discounts we funded",
  REFUND_CLEARING: "Refunds in progress",
  PAYOUT_CLEARING: "Payouts in progress",
  EXTERNAL_PAYMENTS: "Paid outside Stripe",
  SELLER_RESERVE: "Seller reserves",
  DISPUTE_CLEARING: "Disputes in progress",
  DISPUTE_EXPENSE: "Dispute costs",
  PROTECTION_EXPENSE: "Buyer protection costs",
};

/** order:<id>:pay:<paymentId> and friends, in words. */
export function journalText(journalId: string): string {
  if (journalId.startsWith("transfer:")) return "Payout to a seller";
  if (journalId.startsWith("offset:")) return "Debt taken from a payout";
  if (journalId.startsWith("reversal:")) return "Taken back from a seller";
  if (journalId.startsWith("reserve:")) return journalId.endsWith(":held") ? "Put in the seller's reserve" : journalId.endsWith(":released") ? "Reserve released" : "Paid from the seller's reserve";
  if (journalId.startsWith("refund:")) return journalId.endsWith(":waiver") ? "Card fee waived" : "Refund";
  if (journalId.startsWith("chargeback:") && journalId.includes(":canceled-part:")) return journalId.endsWith(":late_win") ? "Canceled order opened again after a dispute was won" : "Canceled order closed after a lost dispute";
  if (journalId.startsWith("chargeback:")) return journalId.endsWith(":lost") ? "Lost bank dispute" : journalId.endsWith(":late_win") ? "Dispute won after a loss" : "Bank dispute money at Stripe";
  if (journalId.startsWith("case:")) return "Covered by us, from a buyer case";
  if (journalId.includes(":processing:")) return "Processing fee";
  if (journalId.includes(":commission:refund:") && journalId.endsWith(":restored")) return "Commission given back";
  if (journalId.includes(":commission:refund:")) return "Commission taken back";
  if (journalId.includes(":commission")) return "Commission";
  if (journalId.includes(":pay:")) return "Payment";
  return "Other";
}

const EMAIL: Record<string, string> = { BUYER_ORDER_PAID: "Order confirmation to the buyer", SELLER_NEW_ORDER: "New order email to a seller", BUYER_ORDER_SHIPPED: "Shipping email to the buyer", BUYER_ORDER_CANCELED: "Cancellation email to the buyer", BUYER_REFUNDED: "Refund email to the buyer", BUYER_CASE: "Case email to the buyer", SELLER_CASE: "Case email to a seller", SELLER_CHARGEBACK: "Dispute email to a seller" };
export const emailText = (kind: string): string => EMAIL[kind] ?? noticeKindText(kind) ?? kind;

export const TRANSFER_TEXT: Record<"PENDING" | "SENT" | "FAILED", StatusText> = {
  PENDING: { tone: "watch", text: "Checking with Stripe" },
  SENT: { tone: "ok", text: "Sent" },
  FAILED: { tone: "action", text: "Failed" },
};

export function refundStatusText(r: { status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED"; settledAt: unknown }): StatusText {
  if (r.status === "FAILED") return { tone: "action", text: "Failed" };
  if (r.status === "PENDING") return { tone: "watch", text: "Checking with Stripe" };
  if (r.status === "PROCESSING") return { tone: "watch", text: "On its way to the bank" };
  return r.settledAt ? { tone: "ok", text: "Refunded" } : { tone: "watch", text: "Refunded, still finishing" };
}

/** What an admin reads after sending a refund, or checking on one. */
export function refundResultText(r: RefundResult): { ok: boolean; text: string } {
  if (r.state === "done") return { ok: true, text: "The refund went through." };
  if (r.state === "finishing") return { ok: true, text: "The buyer's refund went through. A few steps on our side are still waiting for Stripe, and the daily run finishes them." };
  if (r.state === "waiting") return { ok: false, text: "Stripe hasn't given a clear answer yet. Don't send it again. Check with Stripe in a few minutes, or let the daily run do it." };
  return { ok: false, text: "The refund didn't go through. " + (r.failure ?? "") };
}

export const PAYOUT_WAIT_TEXT: Record<WaitReason, StatusText> = {
  held: { tone: "action", text: "On hold" },
  seller_not_active: { tone: "watch", text: "Seller isn't active" },
  seller_not_ready: { tone: "watch", text: "Seller's Stripe isn't ready" },
  fee_pending: { tone: "watch", text: "Waiting for the Stripe fee" },
};

const count = (n: number, one: string, many: string): string => n + " " + (n === 1 ? one : many);

/** What a payout run did. */
export function sweepText(r: SweepReport): string {
  const said: string[] = [];
  if (r.paused) said.push(r.payoutsRan ? "Payouts were paused while this was running, so some sellers weren't paid." : "Payouts are paused, so no seller was paid.");
  if (r.reservesReleased > 0) said.push(count(r.reservesReleased, "reserve was", "reserves were") + " released: " + formatCents(r.reservesReleasedCents) + ".");
  if (r.paid > 0) said.push("Paid " + count(r.paid, "order", "orders") + ": " + formatCents(r.sentCents) + " sent" + (r.offsetCents > 0 ? ", and " + formatCents(r.offsetCents) + " kept for what sellers owed us" : "") + ".");
  if (r.failed > 0) said.push(count(r.failed, "payout", "payouts") + " didn't go through.");
  if (r.waiting > 0) said.push(count(r.waiting, "payout is", "payouts are") + " waiting for a clear answer from Stripe.");
  const skipped = Object.values(r.skipped).reduce((n, v) => n + v, 0);
  if (skipped > 0) said.push(count(skipped, "order was", "orders were") + " skipped and will be looked at again.");
  if (r.more) said.push("There's more to do, so run it again.");
  if (said.length === 0) said.push("Nothing was due.");
  if (r.delivery.delivered > 0) said.push(count(r.delivery.delivered, "shipped order was", "shipped orders were") + " marked as delivered.");
  return said.join(" ");
}

const SKIPPED: Record<NonNullable<PartResult["reason"]>, string> = {
  payouts_paused: "Payouts are paused. Start them again first.",
  wrong_status: "This order can't be paid out in its current status.",
  not_yet: "The payout wait for this order isn't over yet.",
  held: "This order has a payout hold. Release it first.",
  seller_not_active: "The seller's account isn't active.",
  seller_not_ready: "The seller's Stripe account can't take payouts yet.",
  fee_pending: "Stripe hasn't told us its fee yet. Try again in an hour.",
  refund_in_progress: "A refund on this order isn't finished yet. Try again once it is.",
};

/** What happened when an admin retried one payout. */
export function partResultText(r: PartResult): { ok: boolean; text: string } {
  if (r.state === "paid") return { ok: true, text: r.sentCents > 0 ? formatCents(r.sentCents) + " was sent to the seller." : "It all went to what the seller owed us." };
  if (r.state === "closed") return { ok: true, text: "There's nothing left to pay on this order." };
  if (r.state === "waiting") return { ok: false, text: "Stripe hasn't given a clear answer yet. The daily run checks again." };
  return { ok: false, text: r.reason ? SKIPPED[r.reason] : "It didn't go through this time either." };
}
