export type CartItem = { priceId: string; quantity: number };
export const MAX_CART_LINES = 20;
export const MAX_CART_QUANTITY = 20;
export const MAX_CART_TOTAL = 50;

// Never trust persisted or client-supplied price data. Only IDs and bounded quantities cross the boundary.
export function normalizeCartItems(value: unknown): CartItem[] | null {
  if (!Array.isArray(value) || value.length > MAX_CART_LINES) return null;
  const seen = new Set<string>();
  let total = 0;
  for (const item of value) {
    if (!item || typeof item.priceId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(item.priceId) ||
        !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_CART_QUANTITY ||
        seen.has(item.priceId)) return null;
    seen.add(item.priceId);
    total += item.quantity;
    if (total > MAX_CART_TOTAL) return null;
  }
  return value.map(({ priceId, quantity }) => ({ priceId, quantity }));
}
export function changeCartQuantity(items: CartItem[], priceId: string, quantity: number): CartItem[] | null {
  const next = items.filter(i => i.priceId !== priceId);
  if (quantity !== 0) next.push({ priceId, quantity });
  return normalizeCartItems(next);
}
export function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style:"currency", currency:currency.toUpperCase() }).format(amount / 100);
}
export type PaidLine = { stripePriceId: string; quantity: number; amountTotal: number };
export function matchPaidLines(orders: {id:string; stripePriceAtCheckout:string|null;quantity:number}[], lines: PaidLine[], total:number) {
  if (orders.length !== lines.length || !Number.isSafeInteger(total) || total < 0) return null;
  const map = new Map(lines.map(l => [l.stripePriceId,l]));
  if (map.size !== lines.length) return null;
  const amounts = [];
  for (const o of orders) {
    const item = o.stripePriceAtCheckout ? map.get(o.stripePriceAtCheckout) : undefined;
    if (!item || item.quantity !== o.quantity || !Number.isSafeInteger(item.amountTotal) || item.amountTotal < 0) return null;
    amounts.push({id:o.id, amountPaid:item.amountTotal});
  }
  return amounts.reduce((n,i)=>n+i.amountPaid,0) === total ? amounts : null;
}
