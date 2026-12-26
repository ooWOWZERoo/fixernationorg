// Words for bank disputes. Pure, so pages, emails and tests can all use it.
// Buyers only ever read BUYER_BANK_TEXT.
import { isInquiry, stageOf, type Attention } from "./chargeback-core";
import type { NoticeText } from "./case-text";
import type { StatusText } from "./order-text";

export const adminChargebackPath = (id: string) => "/admin/market/chargebacks/" + encodeURIComponent(id);
export const sellerChargebackPath = (id: string) => "/account/seller/chargebacks/" + encodeURIComponent(id);
export const FRAUD_QUEUE_PATH = "/admin/market/chargebacks#fraud-warnings";

export const OWN_WARNING_TEXT = "You're the buyer or on the seller's team for this order, so another admin has to handle this warning.";

export const BUYER_BANK_TEXT = "Your bank is reviewing this payment";

export function chargebackStatusText(c: { stripeStatus: string; evidenceSubmittedAt: unknown }): StatusText {
  const asked = isInquiry(c.stripeStatus);
  switch (stageOf(c.stripeStatus)) {
    case "respond": return c.evidenceSubmittedAt ? { tone: "watch", text: "Evidence sent" } : { tone: "action", text: asked ? "Bank question to answer" : "Needs an answer" };
    case "review": return { tone: "watch", text: "With the bank" };
    case "won": return { tone: "ok", text: "Won" };
    case "lost": return { tone: "neutral", text: "Lost" };
    case "dropped": return { tone: "ok", text: "Closed without a dispute" };
    case "unknown": return { tone: "action", text: "Unknown status" };
  }
}

const REASON: Record<string, string> = {
  bank_cannot_process: "The bank couldn't process it", check_returned: "Returned check", credit_not_processed: "A promised refund didn't arrive", customer_initiated: "The buyer started it with their bank",
  debit_not_authorized: "The payment wasn't authorized", duplicate: "Charged twice", fraudulent: "The buyer says they didn't make this payment", general: "No reason given", incorrect_account_details: "Wrong account details",
  insufficient_funds: "Not enough money in the account", noncompliant: "The bank says card rules weren't followed", product_not_received: "The buyer says it never arrived", product_unacceptable: "The buyer says it wasn't as described",
  subscription_canceled: "The buyer says they had canceled", unrecognized: "The buyer doesn't recognize the payment",
};
/** Stripe can add new ones. Those are shown as they are, without the underscores. */
export const reasonText = (reason: string): string => (Object.hasOwn(REASON, reason) ? REASON[reason] : reason.replace(/_/g, " "));

export const ATTENTION_TEXT: Record<Attention, string> = {
  allocate: "This order has several sellers. Say how much of the disputed amount belongs to each one.",
  policy: "We lost this dispute, but the policy doesn't say who pays for it or when to take money back. Set both on the Policy page, and it's recorded with the next sync.",
  unknown_status: "Stripe gave this dispute a status we don't know. Nothing moves until it changes. Look at it in Stripe.",
  money: "The money Stripe moved doesn't fit the outcome yet. That can take a few days. If it stays like this, compare it with Stripe.",
};
export const attentionText = (code: string | null): string | null => (code && Object.hasOwn(ATTENTION_TEXT, code) ? ATTENTION_TEXT[code as Attention] : null);

export type ChargebackStep = "ASKED" | "OPENED" | "WON" | "LOST" | "LATE_WIN";

/** What a seller is told, on the site and by email. The amounts are on the page. */
export function sellerChargebackNotice(step: ChargebackStep, shop: string): NoticeText {
  switch (step) {
    case "ASKED": return { title: "A bank has a question about a payment", body: "A buyer's bank asked about an order from " + shop + ". The payout for it is on hold. Open it to see what you can do and by when." };
    case "OPENED": return { title: "A payment is disputed", body: "A buyer of " + shop + " disputed a payment with their bank. The payout for that order is on hold. Open it to see the reason and what you can send us." };
    case "WON": return { title: "A bank dispute is over", body: "The dispute about an order from " + shop + " closed in your favor. We've lifted its payout hold." };
    case "LOST": return { title: "A bank dispute was lost", body: "The bank gave the buyer of an order from " + shop + " their money back. Open it to see what that means for your earnings." };
    case "LATE_WIN": return { title: "A bank changed its mind", body: "A dispute about an order from " + shop + " that we had lost was won after all. Your share of it is back in your earnings." };
  }
}

/** For the seller's pages. "respond" is our job, so it isn't shown as theirs unless we asked them for something. */
export function sellerChargebackStatusText(c: { stripeStatus: string; canAnswer: boolean }): StatusText {
  switch (stageOf(c.stripeStatus)) {
    case "respond": return c.canAnswer ? { tone: "action", text: "Tell us what you know" } : { tone: "watch", text: "We're answering it" };
    case "won": case "dropped": return { tone: "ok", text: "Closed in your favor" };
    case "lost": return { tone: "neutral", text: "Lost" };
    default: return { tone: "watch", text: "With the bank" };
  }
}

/** How it ended for the seller, or null while it's open. Amounts are already formatted. */
export function sellerOutcomeText(c: { stripeStatus: string; paysCents: number | null; wonBack: boolean }, pays: string): string | null {
  if (c.wonBack) return "The bank decided for the buyer at first and then changed its mind. Your share is back in your earnings.";
  switch (stageOf(c.stripeStatus)) {
    case "won": case "dropped": return "This is over and nothing comes off your earnings. Its hold on your payout is lifted.";
    case "lost":
      if (c.paysCents === null) return "The bank gave the buyer their money back. We're still working out what that means for your earnings.";
      return c.paysCents === 0 ? "The bank gave the buyer their money back. We carry the loss, so nothing comes off your earnings." : "The bank gave the buyer their money back, and " + pays + " of it comes off your earnings. We take it from your reserve for this order first, then from what we've sent you for it, and anything left from your next payouts.";
    default: return null;
  }
}
