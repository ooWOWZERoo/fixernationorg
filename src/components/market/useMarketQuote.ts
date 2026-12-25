import { useEffect, useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { MarketCart } from "@/components/market/useMarketCart";
import type { PublicQuote } from "@/lib/market/checkout-core";

/** Asks the server for current prices whenever the cart or code changes. A short pause keeps quick clicks to one request. */
export function useMarketQuote(cart: Pick<MarketCart, "ready" | "items">, promoCode = "") {
  const [state, setState] = useState<{ quote: PublicQuote | null; error: string | null; loading: boolean }>({ quote: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const key = JSON.stringify(cart.items);

  useEffect(() => {
    if (!cart.ready) return;
    if (key === "[]") {
      setState({ quote: null, error: null, loading: false });
      return;
    }
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    const timer = setTimeout(async () => {
      const res = await apiRequest<PublicQuote>("/api/market/cart/quote", { method: "POST", body: { items: JSON.parse(key), ...(promoCode ? { promoCode } : {}) } });
      if (live) setState({ quote: res.ok ? res.data : null, error: res.ok ? null : res.error, loading: false });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cart.ready, key, promoCode, tick]);

  return { ...state, reload: () => setTick((t) => t + 1) };
}
