// A seller's own return terms for an item: what they set on the listing, what is saved with the order line, and the words
// for both. Pure: no imports. An item without them follows the default on the Policy page.

export type ReturnShippingPayerName = "BUYER" | "SELLER";
export const RETURN_SHIPPING_PAYERS = ["BUYER", "SELLER"] as const satisfies readonly ReturnShippingPayerName[];

/** Input limits, the same as on the Policy page. Not business rules. */
export const RETURN_LIMITS = { windowDays: 365, restockingFeeBps: 5000, note: 500 } as const;

export type ReturnTerms =
  | { accepted: false; note: string | null }
  /** The fee is what the seller says they may keep. It's shown and suggested to an admin, never taken by itself. */
  | { accepted: true; windowDays: number; shippingPaidBy: ReturnShippingPayerName; restockingFeeBps: number; note: string | null };

/** The listing's columns. All of them are null until the seller fills them in. */
export interface ReturnColumns {
  returnsAccepted: boolean | null;
  returnWindowDays: number | null;
  returnShippingPaidBy: ReturnShippingPayerName | null;
  restockingFeeBps: number | null;
  returnNote: string | null;
}

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Null for a service, and when the seller hasn't said, or what's stored doesn't add up. */
export function returnTermsOf(l: ReturnColumns & { type: string }): ReturnTerms | null {
  if (l.type === "SERVICE" || l.returnsAccepted === null) return null;
  return read({ accepted: l.returnsAccepted, windowDays: l.returnWindowDays, shippingPaidBy: l.returnShippingPaidBy, restockingFeeBps: l.restockingFeeBps ?? 0, note: l.returnNote });
}

/** The terms the buyer bought under, from the order line. Null when the seller hadn't set any. */
export function returnTermsFrom(termsSnapshot: unknown): ReturnTerms | null {
  return read((termsSnapshot as { returns?: unknown } | null)?.returns);
}

function read(value: unknown): ReturnTerms | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const note = typeof v.note === "string" && v.note.trim() !== "" ? v.note : null;
  if (v.accepted === false) return { accepted: false, note };
  if (v.accepted !== true || !whole(v.windowDays, 1, RETURN_LIMITS.windowDays) || !whole(v.restockingFeeBps, 0, RETURN_LIMITS.restockingFeeBps)) return null;
  const shippingPaidBy = RETURN_SHIPPING_PAYERS.find((p) => p === v.shippingPaidBy);
  return shippingPaidBy ? { accepted: true, windowDays: v.windowDays, shippingPaidBy, restockingFeeBps: v.restockingFeeBps, note } : null;
}

const percent = (bps: number): string => String(bps / 100) + "%";

export interface ReturnText {
  lines: string[];
  /** In the seller's own words. Shown as text, never as HTML. */
  note: string | null;
}

/** Works for the buyer and the seller alike. Null when there are no terms to show. */
export function returnText(t: ReturnTerms | null): ReturnText | null {
  if (!t) return null;
  if (!t.accepted) return { lines: ["The seller doesn't take returns on this item.", "The buyer can still report an item that never arrives or isn't as described."], note: t.note };
  return {
    lines: [
      "Returns are accepted for " + t.windowDays + (t.windowDays === 1 ? " day" : " days") + " after delivery.",
      t.shippingPaidBy === "BUYER" ? "The buyer pays for return shipping." : "The seller pays for return shipping.",
      ...(t.restockingFeeBps > 0 ? ["The seller may ask to keep a restocking fee of " + percent(t.restockingFeeBps) + "."] : []),
    ],
    note: t.note,
  };
}

/** What a case for a return follows, in the shape of the Policy page's values. */
export const RETURN_PAYER_POLICY: Record<ReturnShippingPayerName, string> = { BUYER: "buyer_always", SELLER: "seller_always" };
