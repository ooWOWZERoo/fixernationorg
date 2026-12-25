import Link from "next/link";
import { useState } from "react";
import { FOCUS } from "@/components/market/Storefront";
import { useMarketCart } from "@/components/market/useMarketCart";
import { stockLabel, type CartOption } from "@/lib/market/storefront-core";
import { formatCents } from "@/lib/market/terms-form";

export function MarketCartLink() {
  const { count } = useMarketCart();
  return (
    <Link href="/market/cart" className={"font-bold text-navy underline underline-offset-2 " + FOCUS}>
      View cart{count > 0 ? " (" + count + ")" : ""}
    </Link>
  );
}

export function AddToCart({ label, options }: { label: string; options: CartOption[] }) {
  const cart = useMarketCart();
  const [chosen, setChosen] = useState(options.find((o) => o.stock.state !== "out")?.variantId ?? options[0]?.variantId ?? "");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const option = options.find((o) => o.variantId === chosen);
  const soldOut = !option || option.stock.state === "out";

  function add() {
    if (!option) return;
    setNote(cart.add(option.variantId) ? { ok: true, text: "Added to your cart." } : { ok: false, text: "We couldn't add that. A cart holds 20 different items and up to 20 of each." });
  }

  return (
    <div>
      {options.length > 1 && (
        <div className="mb-3 max-w-sm">
          <label htmlFor="cart-option" className="block text-sm font-bold text-navy">Option</label>
          <select
            id="cart-option" value={chosen} onChange={(e) => { setChosen(e.target.value); setNote(null); }}
            className={"mt-1 block w-full rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-base text-ink " + FOCUS}
          >
            {options.map((o) => (
              <option key={o.variantId} value={o.variantId} disabled={o.stock.state === "out"}>
                {o.label}, {formatCents(o.priceCents)}{o.stock.state === "in" ? "" : " (" + stockLabel(o.stock).toLowerCase() + ")"}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button" onClick={add} disabled={soldOut || !cart.ready}
          className={"w-full rounded-lg bg-amber px-5 py-3 text-base font-bold text-navy-dark hover:bg-amber-dark disabled:cursor-not-allowed disabled:bg-cream-panel disabled:text-ink-soft sm:w-auto " + FOCUS}
        >
          {soldOut ? "Sold out" : label}
        </button>
        <MarketCartLink />
      </div>
      <p role="status" className={"mt-2 min-h-5 text-sm font-semibold " + (note?.ok === false ? "text-red-700" : "text-forest")}>{note?.text}</p>
    </div>
  );
}
