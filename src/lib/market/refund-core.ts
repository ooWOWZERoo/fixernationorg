// Refund arithmetic. No database, no Stripe. Every share is worked out from the running
// total of what was refunded, so three small refunds take back exactly what one big one
// would. All of it is counted on what the buyer paid, not on the list price.
import { sellerFundedDiscountCents } from "./checkout-core";
import { MarketRuleError } from "./errors";
import { lineTerms } from "./finalize-core";
import type { JournalEntryInput } from "./ledger-core";
import { refundReversalDelta } from "./money";

export interface RefundableLine {
  id: string;
  grossCents: number;
  discountCents: number;
  taxCents: number;
  platformFeeCents: number;
  fixedFeeShareCents: number;
  processingFeeCents: number | null;
  commissionCents: number;
  /** Refunded so far, before tax. */
  refundedCents: number;
  termsSnapshot: unknown;
}

export interface RefundablePart {
  id: string;
  sellerId: string;
  shippingCents: number;
  shippingDiscountCents: number;
  shippingRefundedCents: number;
  /** The whole part's tax, shipping included. */
  taxCents: number;
  lines: RefundableLine[];
}

/** What to give back, before tax. Tax follows by itself. */
export interface RefundRequest {
  lines: { lineId: string; cents: number }[];
  shipping: { subOrderId: string; cents: number }[];
}

export interface LineShare {
  lineId: string;
  cents: number;
  taxCents: number;
  /** What the affiliate gives back. It comes out of our fee, not from the seller. */
  commissionCents: number;
}

/** One seller's side of a refund. Saved with it, so finishing it later gives the same amounts. */
export interface PartShare {
  subOrderId: string;
  sellerId: string;
  shippingCents: number;
  /** For the whole part, shipping included. */
  taxCents: number;
  /** Our fee that goes back to the seller. */
  feeCents: number;
  /** The part of the discount we had paid for, which we no longer do. */
  discountCents: number;
  /** What it takes from the seller: the refund without tax, plus our discount, less our fee. */
  sellerCents: number;
  /** For the card fee. What the buyer paid for this part without tax, and how much of it was refunded before and after. */
  paidCents: number;
  refundedBeforeCents: number;
  refundedAfterCents: number;
  lines: LineShare[];
}

export interface RefundPlan {
  /** What the buyer gets back in all. */
  amountCents: number;
  taxCents: number;
  shippingCents: number;
  parts: PartShare[];
}

const linePaid = (l: RefundableLine) => l.grossCents - l.discountCents;
const shippingPaid = (p: RefundablePart) => p.shippingCents - p.shippingDiscountCents;

/** The most that can still be given back, before tax. */
export const lineLeft = (l: RefundableLine): number => linePaid(l) - l.refundedCents;
export const shippingLeft = (p: RefundablePart): number => shippingPaid(p) - p.shippingRefundedCents;

/** Everything the buyer hasn't had back yet, on these parts. */
export const everythingLeft = (parts: RefundablePart[]): RefundRequest => ({
  lines: parts.flatMap((p) => p.lines.map((l) => ({ lineId: l.id, cents: lineLeft(l) }))),
  shipping: parts.map((p) => ({ subOrderId: p.id, cents: shippingLeft(p) })),
});

const refuse = (code: string, message: string) => new MarketRuleError(code, message, 400);

function wanted(ids: { id: string; cents: number }[], known: Set<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const { id, cents } of ids) {
    if (!known.has(id) || out.has(id)) throw refuse("refund_unknown_item", "One of these items isn't on this order, or is listed twice.");
    if (!Number.isSafeInteger(cents) || cents < 0) throw refuse("refund_bad_amount", "Enter an amount of zero or more.");
    out.set(id, cents);
  }
  return out;
}

export function planRefund(parts: RefundablePart[], request: RefundRequest): RefundPlan {
  const lines = wanted(request.lines.map((l) => ({ id: l.lineId, cents: l.cents })), new Set(parts.flatMap((p) => p.lines.map((l) => l.id))));
  const shipping = wanted(request.shipping.map((s) => ({ id: s.subOrderId, cents: s.cents })), new Set(parts.map((p) => p.id)));
  const shares = parts.flatMap((p) => {
    const share = planPart(p, lines, shipping.get(p.id) ?? 0);
    return share ? [share] : [];
  });
  const taxCents = shares.reduce((n, s) => n + s.taxCents, 0);
  const shippingCents = shares.reduce((n, s) => n + s.shippingCents, 0);
  const goodsCents = shares.reduce((n, s) => n + s.lines.reduce((m, l) => m + l.cents, 0), 0);
  return { amountCents: goodsCents + shippingCents + taxCents, taxCents, shippingCents, parts: shares };
}

function planPart(p: RefundablePart, wantedLines: Map<string, number>, shipCents: number): PartShare | null {
  const goodsCents = p.lines.reduce((n, l) => n + (wantedLines.get(l.id) ?? 0), 0);
  if (goodsCents + shipCents === 0) return null;
  if (shipCents > shippingLeft(p)) throw refuse("refund_too_much", "That's more shipping than the buyer paid, or than is left to refund.");
  const paidCents = shippingPaid(p) + p.lines.reduce((n, l) => n + linePaid(l), 0);
  const refundedBeforeCents = p.shippingRefundedCents + p.lines.reduce((n, l) => n + l.refundedCents, 0);
  const refundedAfterCents = refundedBeforeCents + goodsCents + shipCents;
  const isLast = refundedAfterCents === paidCents;
  /** Something the buyer got for nothing has no proportion of its own. It goes back with the last cent of the part. */
  const share = (amount: number, paid: number, before: number, after: number) => (paid > 0 ? refundReversalDelta(amount, paid, before, after) : isLast ? amount : 0);

  let feeCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  const lines: LineShare[] = [];
  for (const l of p.lines) {
    const cents = wantedLines.get(l.id) ?? 0;
    if (cents > lineLeft(l)) throw refuse("refund_too_much", "That's more than the buyer paid for this item, or than is left to refund.");
    const of = (amount: number) => share(amount, linePaid(l), l.refundedCents, l.refundedCents + cents);
    const lineTax = of(l.taxCents);
    const commissionCents = of(l.commissionCents);
    feeCents += of(l.platformFeeCents) + of(l.fixedFeeShareCents);
    if (lineTerms(l).memberDiscountFundedBy !== "SELLER") discountCents += of(l.discountCents);
    taxCents += lineTax;
    if (cents + lineTax + commissionCents > 0) lines.push({ lineId: l.id, cents, taxCents: lineTax, commissionCents });
  }
  const ofShipping = (amount: number) => share(amount, shippingPaid(p), p.shippingRefundedCents, p.shippingRefundedCents + shipCents);
  const funded = p.lines.map((l) => ({ discountCents: 0, fundedBy: lineTerms(l).memberDiscountFundedBy }));
  discountCents += ofShipping(p.shippingDiscountCents - sellerFundedDiscountCents(funded, p.shippingDiscountCents));
  taxCents += ofShipping(p.taxCents - p.lines.reduce((n, l) => n + l.taxCents, 0));
  return {
    subOrderId: p.id, sellerId: p.sellerId, shippingCents: shipCents, taxCents, feeCents, discountCents,
    sellerCents: goodsCents + shipCents + discountCents - feeCents, paidCents, refundedBeforeCents, refundedAfterCents, lines,
  };
}

/** True when this refund gives back the last of what the buyer paid for the part. */
export const refundsAll = (s: PartShare): boolean => s.refundedAfterCents === s.paidCents;

/**
 * This refund's share of the card fee the seller paid. Stripe keeps it, so the seller
 * carries it (R8) unless it's waived. Zero when the terms say we pay the card fee.
 * Null while Stripe hasn't told us what the fee was.
 */
export function cardFeeShare(share: PartShare, lines: Pick<RefundableLine, "id" | "processingFeeCents" | "termsSnapshot">[]): number | null {
  const sellerPaid = lines.filter((l) => lineTerms(l).processingPaidBy === "SELLER");
  if (sellerPaid.some((l) => l.processingFeeCents === null)) return null;
  const fee = sellerPaid.reduce((n, l) => n + (l.processingFeeCents ?? 0), 0);
  return refundReversalDelta(fee, share.paidCents, share.refundedBeforeCents, share.refundedAfterCents);
}

/** refund:<id>. The card fee isn't in it: the seller doesn't get it back. */
export function refundEntries(orderId: string, stripeRefundId: string, plan: RefundPlan): JournalEntryInput[] {
  const type = "REFUND" as const;
  const entries: JournalEntryInput[] = [{ account: "REFUND_CLEARING", amountCents: -plan.amountCents, type, orderId, stripeRef: stripeRefundId }];
  for (const s of plan.parts) {
    const part = { type, orderId, subOrderId: s.subOrderId, sellerId: s.sellerId };
    entries.push(
      { ...part, account: "SELLER_PAYABLE", amountCents: s.sellerCents },
      { ...part, account: "PLATFORM_REVENUE", amountCents: s.feeCents },
      { ...part, account: "TAX_PAYABLE", amountCents: s.taxCents },
      { ...part, account: "DISCOUNT_EXPENSE", amountCents: -s.discountCents },
    );
  }
  return entries.filter((e) => e.amountCents !== 0);
}

/** refund:<id>:waiver. We take over the card fee the seller had paid. What buyer protection had covered of it changes its name and isn't paid to the seller again. */
export function waiverEntries(orderId: string, waived: { subOrderId: string; sellerId: string; cents: number; protectionCents?: number }[]): JournalEntryInput[] {
  return waived.filter((w) => w.cents > 0).flatMap((w) => {
    const covered = w.protectionCents ?? 0;
    const part = { type: "REFUND" as const, orderId, subOrderId: w.subOrderId, sellerId: w.sellerId, memo: "Card fee waived for the seller" };
    return [
      { ...part, account: "PROCESSING_EXPENSE" as const, amountCents: w.cents },
      { ...part, account: "PROTECTION_EXPENSE" as const, amountCents: 0 - covered, memo: "Card fee that buyer protection had covered" },
      { ...part, account: "SELLER_PAYABLE" as const, amountCents: covered - w.cents },
    ].filter((e) => e.amountCents !== 0);
  });
}

/** reversal:<id>. Money taken back from the seller's Stripe account. */
export function reversalEntries(a: { orderId: string; subOrderId: string; sellerId: string; cents: number; stripeReversalId: string }): JournalEntryInput[] {
  const part = { type: "TRANSFER_REVERSAL" as const, orderId: a.orderId, subOrderId: a.subOrderId, sellerId: a.sellerId };
  return [{ ...part, account: "PAYOUT_CLEARING", amountCents: a.cents, stripeRef: a.stripeReversalId }, { ...part, account: "SELLER_PAYABLE", amountCents: -a.cents }];
}

/**
 * How much to take back from each transfer: no more than this refund cost the seller, no
 * more than they now owe on this part, and no more than is left of what we sent them.
 */
export function planReversals(a: { refundCents: number; debtCents: number; transfers: { id: string; leftCents: number }[] }): { transferId: string; cents: number }[] {
  let left = Math.min(Math.max(0, a.refundCents), Math.max(0, a.debtCents));
  const out: { transferId: string; cents: number }[] = [];
  for (const t of a.transfers) {
    const cents = Math.min(left, Math.max(0, t.leftCents));
    if (cents <= 0) continue;
    out.push({ transferId: t.id, cents });
    left -= cents;
  }
  return out;
}
