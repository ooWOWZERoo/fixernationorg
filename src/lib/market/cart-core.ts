// What a marketplace cart may hold. Pure: no imports, so the browser and the server
// share it. A cart is only option ids and quantities. Prices never come from here.

export interface MarketCartItem {
  variantId: string;
  quantity: number;
}

export const MAX_MARKET_CART_LINES = 20;
export const MAX_MARKET_CART_QUANTITY = 20;
/** The same option may be sent more than once, so the raw list can be a little longer than the cart. */
const MAX_RAW_ITEMS = 100;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

/** Adds up repeats first, then checks the limits. Null when anything is wrong. An empty cart is fine. */
export function normalizeMarketCartItems(value: unknown): MarketCartItem[] | null {
  if (!Array.isArray(value) || value.length > MAX_RAW_ITEMS) return null;
  const totals = new Map<string, number>();
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { variantId, quantity } = item as Record<string, unknown>;
    if (typeof variantId !== "string" || !ID.test(variantId)) return null;
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1) return null;
    const sum = (totals.get(variantId) ?? 0) + quantity;
    if (sum > MAX_MARKET_CART_QUANTITY) return null;
    totals.set(variantId, sum);
  }
  if (totals.size > MAX_MARKET_CART_LINES) return null;
  return [...totals].map(([variantId, quantity]) => ({ variantId, quantity }));
}

/** Zero removes the item. Keeps the order of the list. Null when the change would break a limit. */
export function setMarketCartQuantity(items: MarketCartItem[], variantId: string, quantity: number): MarketCartItem[] | null {
  if (quantity === 0) return items.filter((i) => i.variantId !== variantId);
  const known = items.some((i) => i.variantId === variantId);
  return normalizeMarketCartItems(known ? items.map((i) => (i.variantId === variantId ? { variantId, quantity } : i)) : [...items, { variantId, quantity }]);
}

/** Reads what the browser saved. Anything unreadable is an empty cart. */
export function parseStoredCart(text: string | null): MarketCartItem[] {
  try {
    return normalizeMarketCartItems(JSON.parse(text ?? "[]")) ?? [];
  } catch {
    return [];
  }
}
