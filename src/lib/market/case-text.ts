// Words for buyer cases. Pure, so pages, emails and tests can all use it.
import type { CaseAction, CaseKind, CaseOutcome, CaseStatus } from "./case-core";
import type { StatusText } from "./order-text";
import { formatCents } from "./terms-form";

export const adminCasePath = (id: string) => "/admin/market/cases/" + encodeURIComponent(id);
export const buyerCasePath = (id: string) => "/account/market-cases/" + encodeURIComponent(id);
export const sellerCasePath = (id: string) => "/account/seller/cases/" + encodeURIComponent(id);

export const KIND_TEXT: Record<CaseKind, { label: string; help: string }> = {
  NOT_RECEIVED: { label: "It never arrived", help: "The item hasn't turned up, or it says delivered and you don't have it." },
  NOT_AS_DESCRIBED: { label: "It isn't what the listing said", help: "It's the wrong item, it's damaged, or it doesn't match the description." },
  RETURN: { label: "I'd like to return it", help: "Nothing is wrong with it, but you want to send it back." },
  SERVICE_PROBLEM: { label: "Something went wrong with the service", help: "The visit didn't happen, or the work wasn't what you agreed." },
};

const BUYER: Record<CaseStatus, StatusText> = {
  OPEN: { tone: "watch", text: "Waiting for the seller" },
  SELLER_RESPONDED: { tone: "action", text: "The seller answered" },
  AWAITING_RETURN: { tone: "action", text: "Send the item back" },
  RETURN_IN_TRANSIT: { tone: "watch", text: "Return on its way" },
  RETURN_RECEIVED: { tone: "watch", text: "Return received" },
  ESCALATED: { tone: "watch", text: "With our team" },
  RESOLVED: { tone: "ok", text: "Settled" },
  WITHDRAWN: { tone: "neutral", text: "Withdrawn" },
};
const ADMIN: Record<CaseStatus, StatusText> = {
  OPEN: { tone: "watch", text: "Waiting for the seller" },
  SELLER_RESPONDED: { tone: "watch", text: "Seller answered" },
  AWAITING_RETURN: { tone: "watch", text: "Waiting for the return" },
  RETURN_IN_TRANSIT: { tone: "watch", text: "Return on its way" },
  RETURN_RECEIVED: { tone: "action", text: "Return received" },
  ESCALATED: { tone: "action", text: "With our team" },
  RESOLVED: { tone: "ok", text: "Settled" },
  WITHDRAWN: { tone: "neutral", text: "Withdrawn" },
};
const SELLER: Record<CaseStatus, StatusText> = {
  ...BUYER,
  OPEN: { tone: "action", text: "Needs your answer" },
  SELLER_RESPONDED: { tone: "watch", text: "You answered" },
  AWAITING_RETURN: { tone: "watch", text: "Waiting for the return" },
  RETURN_IN_TRANSIT: { tone: "action", text: "Return on its way to you" },
};
export const caseStatusText = (side: "BUYER" | "SELLER" | "ADMIN", status: CaseStatus): StatusText => ({ BUYER, SELLER, ADMIN })[side][status];

/** What the seller offered. It stays an offer until our team acts on it. */
export function proposalText(outcome: CaseOutcome, cents: number | null): string {
  switch (outcome) {
    case "REFUND_FULL": return "The seller agreed to refund " + formatCents(cents ?? 0) + ", before tax.";
    case "REFUND_PARTIAL": return "The seller offered to refund " + formatCents(cents ?? 0) + ", before tax.";
    case "REPLACEMENT": return "The seller offered to replace the item or do the work again.";
    case "NO_REFUND": return "The seller declined.";
  }
}
export const NOT_PAID_YET = "No money has moved yet. Our team handles every refund.";

/** One line in the case's history. */
export function stepText(action: CaseAction | "OPENED", cents: number | null): string {
  switch (action) {
    case "OPENED": return "The buyer opened this case.";
    case "ACCEPT_REFUND": return proposalText("REFUND_FULL", cents);
    case "OFFER_PARTIAL": return proposalText("REFUND_PARTIAL", cents);
    case "OFFER_REPLACEMENT": return proposalText("REPLACEMENT", null);
    case "DECLINE": return proposalText("NO_REFUND", null);
    case "APPROVE_RETURN": return "The seller agreed to take the item back.";
    case "RETURN_SENT": return "The buyer sent the item back.";
    case "RETURN_RECEIVED": return "The seller has the item back.";
    case "ESCALATE": return "The buyer asked our team to step in.";
    case "TIME_OUT": return "The seller didn't answer in time, so this went to our team.";
    case "WITHDRAW": return "The buyer withdrew this case.";
  }
}

/** What our team decided. The reason is shown next to it on the case. */
export function decidedText(outcome: CaseOutcome, cents: number | null): string {
  switch (outcome) {
    case "REFUND_FULL": return "Our team decided on a full refund: " + formatCents(cents ?? 0) + ", before tax.";
    case "REFUND_PARTIAL": return "Our team decided on a partial refund: " + formatCents(cents ?? 0) + ", before tax.";
    case "REPLACEMENT": return "Our team decided the seller should replace the item or do the work again.";
    case "NO_REFUND": return "Our team decided against a refund.";
  }
}
export const DECIDED_STEP: Record<CaseOutcome, CaseNoticeStep> = { REFUND_FULL: "DECIDED_REFUND", REFUND_PARTIAL: "DECIDED_REFUND", REPLACEMENT: "DECIDED_REPLACEMENT", NO_REFUND: "DECIDED_NO_REFUND" };
export const OUTCOME_TEXT: Record<CaseOutcome, string> = { REFUND_FULL: "Full refund", REFUND_PARTIAL: "Partial refund", REPLACEMENT: "Replace it or redo the work", NO_REFUND: "No refund" };

export type CaseNoticeStep = CaseAction | "OPENED" | "MESSAGE" | "REOPENED" | "DECIDED_REFUND" | "DECIDED_REPLACEMENT" | "DECIDED_NO_REFUND";
export interface NoticeText { title: string; body: string }

/** What each side is told, on the site and by email. No statement text, no message text and no address, ever. Null when that side isn't told. */
export function noticeText(step: CaseNoticeStep, to: "BUYER" | "SELLER", shop: string): NoticeText | null {
  if (to === "SELLER") {
    switch (step) {
      case "OPENED": return { title: "A buyer needs your help", body: "Someone who bought from " + shop + " opened a case. Open it to see what's wrong and when your answer is due." };
      case "MESSAGE": return { title: "New message on a case", body: "The buyer wrote to " + shop + " about a case." };
      case "RETURN_SENT": return { title: "A return is on its way", body: "The buyer sent an item back to " + shop + ". The tracking number is on the case." };
      case "ESCALATE": return { title: "A case went to our team", body: "The buyer asked us to step in on a case with " + shop + ". You can still add messages." };
      case "TIME_OUT": return { title: "A case went to our team", body: "The time to answer a buyer of " + shop + " ran out, so we're looking at it now. You can still add messages." };
      case "WITHDRAW": return { title: "A buyer withdrew their case", body: "You don't need to answer the case with " + shop + " any more." };
      case "REOPENED": return { title: "A case is open again", body: "The refund for a case with " + shop + " didn't reach the buyer, so our team is looking at it again. The payout for that order is on hold." };
      case "DECIDED_REFUND": return { title: "We decided a case", body: "We refunded a buyer of " + shop + ". The case shows how much and why." };
      case "DECIDED_REPLACEMENT": return { title: "We decided a case", body: "We decided that " + shop + " should replace an item or do the work again. The case says why. Please get in touch with the buyer." };
      case "DECIDED_NO_REFUND": return { title: "We decided a case", body: "A buyer of " + shop + " won't be getting a refund. The case says why." };
      default: return null;
    }
  }
  switch (step) {
    case "ACCEPT_REFUND": return { title: "The seller agreed to a refund", body: shop + " agreed to refund you. " + NOT_PAID_YET };
    case "OFFER_PARTIAL": return { title: "The seller made you an offer", body: shop + " offered a partial refund. If it isn't enough, you can ask our team to step in." };
    case "OFFER_REPLACEMENT": return { title: "The seller made you an offer", body: shop + " offered to put it right. If that doesn't work for you, you can ask our team to step in." };
    case "APPROVE_RETURN": return { title: "You can send it back", body: shop + " agreed to a return. Open the case to see how, and add your tracking number once it's sent." };
    case "DECLINE": return { title: "The seller declined your case", body: shop + " said no. You can read why, and ask our team to step in if you don't agree." };
    case "RETURN_RECEIVED": return { title: "The seller has your return", body: shop + " says your item is back with them. " + NOT_PAID_YET };
    case "TIME_OUT": return { title: "Our team is looking at your case", body: shop + " didn't answer in time, so your case came to us. You don't need to do anything." };
    case "REOPENED": return { title: "Your refund didn't arrive", body: "Your bank sent back the refund for your order from " + shop + ". We've opened your case again, and our team will get in touch about another way to pay you." };
    case "DECIDED_REFUND": return { title: "Your case is settled", body: "We decided you should get a refund for your order from " + shop + ", and it's on its way. The case shows how much and why." };
    case "DECIDED_REPLACEMENT": return { title: "Your case is settled", body: "We decided that " + shop + " should replace the item or do the work again. The case says why." };
    case "DECIDED_NO_REFUND": return { title: "Your case is settled", body: "We looked at your case with " + shop + " and decided against a refund. The case says why." };
    case "MESSAGE": return { title: "New message on your case", body: shop + " wrote to you about your case." };
    default: return null;
  }
}

export const RETURN_SHIPPING_TEXT: Record<string, string> = {
  seller_when_faulty: "The seller pays for return shipping if the item is wrong or faulty. For a change of mind, the buyer does.",
  seller_always: "The seller pays for return shipping.",
  buyer_always: "The buyer pays for return shipping.",
};
