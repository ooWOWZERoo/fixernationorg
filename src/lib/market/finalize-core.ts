// Money rules for a paid checkout: does what Stripe charged match the order, and
// what goes in the ledger. No database, so it can be unit tested.
import { sellerFundedDiscountCents } from "./checkout-core";
import { MarketError } from "./errors";
import type { CheckoutLineItemInfo, CheckoutSessionInfo } from "./gateway/types";
import type { JournalEntryInput } from "./ledger-core";
import { allocateLargestRemainder } from "./money";
import type { FeePayerName, TermsFields } from "./terms";

export interface PaidLine {
  id: string;
  quantity: number;
  grossCents: number;
  discountCents: number;
  platformFeeCents: number;
  fixedFeeShareCents: number;
  termsSnapshot: unknown;
}

export interface PaidSubOrder {
  id: string;
  sellerId: string;
  itemsCents: number;
  shippingCents: number;
  shippingDiscountCents: number;
  platformFeeCents: number;
  fixedFeeCents: number;
  lines: PaidLine[];
}

/** The terms saved with the line. A snapshot that can't be read must never be treated as "no terms". */
export function lineTerms(line: Pick<PaidLine, "id" | "termsSnapshot">): TermsFields {
  const terms = (line.termsSnapshot as { terms?: TermsFields } | null)?.terms;
  if (!terms || typeof terms !== "object") throw new MarketError("terms_unreadable", "The terms saved with order line " + line.id + " can't be read.");
  return terms;
}

export interface StripeAmounts {
  totalCents: number;
  taxCents: number;
  discountCents: number;
  lines: Map<string, { discountCents: number; taxCents: number }>;
  /** By sub-order id. A seller with free shipping isn't here. */
  shipping: Map<string, { discountCents: number; taxCents: number }>;
}

const mismatch = (what: string) => new MarketError("payment_mismatch", "What Stripe charged doesn't match the order: " + what + ".");

/**
 * Checks every Stripe line against the order, by our own ids, then takes tax and
 * discount from Stripe. Throws on any difference in what was sold or its price
 * before discount and tax, or when Stripe's own amounts don't add up.
 */
export function matchPaidSession(subOrders: PaidSubOrder[], session: Pick<CheckoutSessionInfo, "amountTotalCents" | "amountTaxCents" | "amountDiscountCents">, items: CheckoutLineItemInfo[]): StripeAmounts {
  const ours = new Map(subOrders.flatMap((s) => s.lines.map((l) => [l.id, l] as const)));
  const lines: StripeAmounts["lines"] = new Map();
  const shipping: StripeAmounts["shipping"] = new Map();
  const shippingCharged = new Map<string, number>();
  let [totalCents, taxCents, discountCents] = [0, 0, 0];

  for (const item of items) {
    if (item.amountSubtotalCents - item.amountDiscountCents + item.amountTaxCents !== item.amountTotalCents || item.amountDiscountCents < 0 || item.amountTaxCents < 0) {
      throw mismatch("a line's amounts don't add up");
    }
    const { marketLineId, marketShippingFor } = item.metadata;
    if (marketLineId) {
      const line = ours.get(marketLineId);
      if (!line || lines.has(marketLineId)) throw mismatch("it has an item we don't know, or one twice");
      if (item.quantity !== line.quantity || item.amountSubtotalCents !== line.grossCents) throw mismatch("line " + line.id + " has a different quantity or price");
      lines.set(marketLineId, { discountCents: item.amountDiscountCents, taxCents: item.amountTaxCents });
    } else if (marketShippingFor && subOrders.some((s) => s.id === marketShippingFor)) {
      // One line per shipping profile, so a seller can have several.
      const sum = shipping.get(marketShippingFor) ?? { discountCents: 0, taxCents: 0 };
      shipping.set(marketShippingFor, { discountCents: sum.discountCents + item.amountDiscountCents, taxCents: sum.taxCents + item.amountTaxCents });
      shippingCharged.set(marketShippingFor, (shippingCharged.get(marketShippingFor) ?? 0) + item.amountSubtotalCents);
    } else {
      throw mismatch("it has a line that isn't ours");
    }
    totalCents += item.amountTotalCents;
    taxCents += item.amountTaxCents;
    discountCents += item.amountDiscountCents;
  }
  if (lines.size !== ours.size) throw mismatch("an item is missing");
  for (const s of subOrders) if ((shippingCharged.get(s.id) ?? 0) !== s.shippingCents) throw mismatch("shipping for part " + s.id + " is different");
  if (totalCents !== session.amountTotalCents) throw mismatch("the lines don't add up to the total");
  if (session.amountTaxCents !== null && session.amountTaxCents !== taxCents) throw mismatch("the tax doesn't add up");
  if (session.amountDiscountCents !== null && session.amountDiscountCents !== discountCents) throw mismatch("the discount doesn't add up");
  if (totalCents <= 0) throw mismatch("nothing was charged");
  return { totalCents, taxCents, discountCents, lines, shipping };
}

/** The order with Stripe's discount and tax in place of the ones we expected. */
export function applyStripeAmounts(subOrders: PaidSubOrder[], paid: StripeAmounts) {
  return subOrders.map((s) => {
    const ship = paid.shipping.get(s.id) ?? { discountCents: 0, taxCents: 0 };
    const lines = s.lines.map((l) => ({ ...l, ...paid.lines.get(l.id)! }));
    const sellerFundedCents = sellerFundedDiscountCents(lines.map((l) => ({ discountCents: l.discountCents, fundedBy: lineTerms(l).memberDiscountFundedBy })), ship.discountCents);
    return {
      ...s,
      lines,
      shippingDiscountCents: ship.discountCents,
      discountCents: lines.reduce((a, l) => a + l.discountCents, ship.discountCents),
      taxCents: lines.reduce((a, l) => a + l.taxCents, ship.taxCents),
      sellerFundedCents,
      /** What the seller is owed until the processing fee is known. */
      sellerOwedCents: s.itemsCents + s.shippingCents - s.platformFeeCents - s.fixedFeeCents - sellerFundedCents,
    };
  });
}

export type SettledSubOrder = ReturnType<typeof applyStripeAmounts>[number];

/** order:<id>:pay:<paymentId>. Debits positive, credits negative, no zero entries. */
export function paymentEntries(orderId: string, chargeId: string, totalCents: number, subOrders: SettledSubOrder[]): JournalEntryInput[] {
  const type = "ORDER_PAYMENT" as const;
  const entries: JournalEntryInput[] = [{ account: "PLATFORM_CASH", amountCents: totalCents, type, orderId, stripeRef: chargeId }];
  for (const s of subOrders) {
    const part = { type, orderId, subOrderId: s.id, sellerId: s.sellerId };
    entries.push(
      { ...part, account: "SELLER_PAYABLE", amountCents: -s.sellerOwedCents },
      { ...part, account: "PLATFORM_REVENUE", amountCents: -(s.platformFeeCents + s.fixedFeeCents) },
      { ...part, account: "TAX_PAYABLE", amountCents: -s.taxCents },
      { ...part, account: "DISCOUNT_EXPENSE", amountCents: s.discountCents - s.sellerFundedCents },
    );
  }
  return entries.filter((e) => e.amountCents !== 0);
}

export interface ProcessingShare {
  lineId: string;
  subOrderId: string;
  sellerId: string;
  cents: number;
  paidBy: FeePayerName;
}

/**
 * Splits Stripe's fee over the lines by what the buyer paid for each, tax left
 * out. A line's part of the shipping counts too: that is spread over the
 * seller's own lines first, by what they paid for each.
 */
export function splitProcessingFee(feeCents: number, subOrders: PaidSubOrder[]): ProcessingShare[] {
  const rows = subOrders.flatMap((s) => {
    const goods = s.lines.map((l) => l.grossCents - l.discountCents);
    const weights = goods.some((g) => g > 0) ? goods : goods.map(() => 1);
    const ship = allocateLargestRemainder(s.shippingCents - s.shippingDiscountCents, weights, s.lines.map((l) => l.id));
    return s.lines.map((l, i) => {
      const paidBy = lineTerms(l).processingPaidBy;
      if (paidBy !== "SELLER" && paidBy !== "PLATFORM") throw new MarketError("terms_unreadable", "The terms saved with order line " + l.id + " don't say who pays the processing fee.");
      return { lineId: l.id, subOrderId: s.id, sellerId: s.sellerId, paidCents: goods[i] + ship[i], paidBy };
    });
  });
  const shares = allocateLargestRemainder(feeCents, rows.map((r) => r.paidCents), rows.map((r) => r.lineId));
  return rows.map(({ paidCents: _paidCents, ...r }, i) => ({ ...r, cents: shares[i] }));
}

/** order:<id>:processing:<paymentId>. One entry per seller and payer. */
export function processingEntries(orderId: string, chargeId: string, feeCents: number, shares: ProcessingShare[]): JournalEntryInput[] {
  const type = "PROCESSING_FEE" as const;
  const sums = new Map<string, JournalEntryInput>();
  for (const s of shares) {
    const account = s.paidBy === "SELLER" ? "SELLER_PAYABLE" : "PROCESSING_EXPENSE";
    const key = s.subOrderId + account;
    const entry = sums.get(key) ?? { account, amountCents: 0, type, orderId, subOrderId: s.subOrderId, sellerId: s.sellerId };
    sums.set(key, { ...entry, amountCents: entry.amountCents + s.cents });
  }
  return [{ account: "PLATFORM_CASH" as const, amountCents: -feeCents, type, orderId, stripeRef: chargeId }, ...sums.values()].filter((e) => e.amountCents !== 0);
}

/** What one line adds to the seller's net. Shipping and any discount on it are on top, for the whole part. */
export function lineNetCents(l: PaidLine & { processingFeeCents: number | null }): number {
  const terms = lineTerms(l);
  return (
    l.grossCents - l.platformFeeCents - l.fixedFeeShareCents -
    sellerFundedDiscountCents([{ discountCents: l.discountCents, fundedBy: terms.memberDiscountFundedBy }], 0) -
    (terms.processingPaidBy === "SELLER" ? l.processingFeeCents ?? 0 : 0)
  );
}
