import { useCallback, useEffect, useState } from "react";
import { parseStoredCart, setMarketCartQuantity, type MarketCartItem } from "@/lib/market/cart-core";

// The marketplace cart lives in this browser, apart from the book cart.
const KEY = "fno-market-cart-v1";
const CHANGED = "fno-market-cart-changed";

function load(): MarketCartItem[] {
  try {
    return parseStoredCart(localStorage.getItem(KEY));
  } catch {
    return [];
  }
}

export interface MarketCart {
  /** False until the saved cart has been read, so the page doesn't flash "empty". */
  ready: boolean;
  items: MarketCartItem[];
  count: number;
  /** False when the cart is full, or the browser won't save it. */
  add: (variantId: string, quantity?: number) => boolean;
  setQuantity: (variantId: string, quantity: number) => boolean;
}

/** Every copy of the cart on the page, and in other tabs, stays in step. */
export function useMarketCart(): MarketCart {
  const [items, setItems] = useState<MarketCartItem[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const read = () => setItems(load());
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) read();
    };
    read();
    setReady(true);
    window.addEventListener("storage", onStorage);
    window.addEventListener(CHANGED, read);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(CHANGED, read);
    };
  }, []);

  const setQuantity = useCallback((variantId: string, quantity: number) => {
    const next = setMarketCartQuantity(load(), variantId, quantity);
    if (!next) return false;
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      return false;
    }
    window.dispatchEvent(new Event(CHANGED));
    return true;
  }, []);

  const add = useCallback(
    (variantId: string, quantity = 1) => setQuantity(variantId, (load().find((i) => i.variantId === variantId)?.quantity ?? 0) + quantity),
    [setQuantity],
  );

  return { ready, items, count: items.reduce((n, i) => n + i.quantity, 0), add, setQuantity };
}
