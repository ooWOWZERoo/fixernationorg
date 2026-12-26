import Head from "next/head";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { QuoteTotals, cartCard, cartPrimary, taxNoteFor } from "@/components/market/QuoteSummary";
import { ReturnTermsText } from "@/components/market/ReturnTerms";
import { Breadcrumbs, FOCUS, SECTION } from "@/components/market/Storefront";
import { useMarketCart } from "@/components/market/useMarketCart";
import { useMarketQuote } from "@/components/market/useMarketQuote";
import { MAX_MARKET_CART_QUANTITY } from "@/lib/market/cart-core";
import { getMarketFlags } from "@/lib/market/flags";
import { checkoutGate } from "@/lib/market/gate";
import { formatCents } from "@/lib/market/terms-form";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  automaticTax: boolean;
}

const QUANTITIES = Array.from({ length: MAX_MARKET_CART_QUANTITY }, (_, i) => i + 1);

const MarketCartPage: NextPageWithLayout<Props> = ({ automaticTax }) => {
  const cart = useMarketCart();
  const { quote, error, loading, reload } = useMarketQuote(cart);
  const { query } = useRouter();
  const [saveError, setSaveError] = useState(false);
  const empty = cart.ready && cart.items.length === 0;
  const set = (variantId: string, quantity: number) => setSaveError(!cart.setQuantity(variantId, quantity));

  return (
    <div className={SECTION + " py-10"}>
      <Head>
        <title>Your cart | Fixer Market</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <Breadcrumbs items={[{ label: "Fixer Market", href: "/market" }, { label: "Your cart" }]} />
      <h1 className="mt-4 font-display text-4xl text-navy">Your cart</h1>

      {query.checkout === "canceled" && (
        <p role="status" className="mt-5 rounded-xl bg-cream-panel p-4 text-ink">
          You left before paying, so you haven&apos;t been charged. Your items are still in your cart.
        </p>
      )}
      {error && (
        <div role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-red-800">
          <p>{error}</p>
          <button type="button" onClick={reload} className={"mt-2 font-bold underline " + FOCUS}>Try again</button>
        </div>
      )}
      {saveError && <p role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-red-800">Your browser didn&apos;t save that change. Check that it allows this site to store data.</p>}

      {!cart.ready && <p role="status" className="mt-8 text-ink-soft">Loading your cart...</p>}
      {empty && (
        <div className="mt-8 rounded-2xl border border-dashed border-ink-soft/40 bg-white px-6 py-12 text-center">
          <p className="font-display text-2xl text-navy">Your cart is empty.</p>
          <Link href="/market" className={"mt-4 inline-block font-bold text-navy underline underline-offset-2 " + FOCUS}>Browse Fixer Market</Link>
        </div>
      )}

      {cart.ready && !empty && (
        <div className="mt-8 grid gap-6 lg:grid-cols-[1.6fr_1fr]">
          <ul className="space-y-3">
            {cart.items.map(({ variantId, quantity }) => {
              const line = quote?.lines.find((l) => l.variantId === variantId);
              const name = line?.title ?? (line ? "Item no longer for sale" : "Checking this item...");
              return (
                <li key={variantId} className={cartCard}>
                  <div className="flex gap-4">
                    <div className="h-20 w-24 shrink-0 overflow-hidden rounded-lg bg-cream-panel">
                      {line?.imageUrl && <Image src={line.imageUrl} alt="" width={192} height={160} className="h-full w-full object-cover" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h2 className="font-bold text-navy">{line?.slug ? <Link href={"/market/l/" + line.slug} className={"underline underline-offset-2 " + FOCUS}>{name}</Link> : name}</h2>
                        {line?.grossCents != null && <strong className="tabular-nums text-ink">{formatCents(line.grossCents)}</strong>}
                      </div>
                      {line?.title && (
                        <p className="text-sm text-ink-soft">
                          {line.option ? line.option + ", from " : "From "}{line.sellerName}{line.unitPriceCents != null && ", " + formatCents(line.unitPriceCents) + " each"}
                        </p>
                      )}
                      {line?.returns && <ReturnTermsText returns={line.returns} className="mt-2 text-sm text-ink-soft" />}
                      {line?.problem && <p className="mt-2 text-sm font-semibold text-red-700"><span aria-hidden="true">! </span>{line.problem}</p>}
                      <div className="mt-3 flex flex-wrap items-center gap-3">
                        <label htmlFor={"qty-" + variantId} className="text-sm font-bold text-navy">Quantity<span className="sr-only"> of {name}</span></label>
                        <select id={"qty-" + variantId} value={quantity} onChange={(e) => set(variantId, Number(e.target.value))} className={"rounded-lg border border-ink-soft/50 bg-white py-1.5 pl-3 pr-8 text-sm " + FOCUS}>
                          {QUANTITIES.map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <button type="button" onClick={() => set(variantId, 0)} className={"text-sm font-bold text-navy underline underline-offset-2 " + FOCUS}>Remove<span className="sr-only"> {name}</span></button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <section aria-labelledby="summary-heading" className={cartCard + " h-fit"}>
            <h2 id="summary-heading" className="font-display text-2xl text-navy">Order summary</h2>
            <div className="mt-3" aria-live="polite" aria-busy={loading}>
              {quote?.totals ? (
                <QuoteTotals totals={quote.totals} taxNote={taxNoteFor(automaticTax)} />
              ) : (
                <p className={quote?.problem ? "font-semibold text-red-700" : "text-ink-soft"}>
                  {quote?.problem ?? (loading ? "Checking prices..." : quote ? "Fix the items marked in red to see your total." : "We couldn't work out your total.")}
                </p>
              )}
            </div>
            <div className="mt-5">
              {quote?.totals && !loading ? <Link href="/market/checkout" className={cartPrimary}>Go to checkout</Link> : <button type="button" disabled className={cartPrimary}>Go to checkout</button>}
            </div>
            <p className="mt-3 text-sm text-ink-soft">You can add a promo code on the next page.</p>
          </section>
        </div>
      )}
    </div>
  );
};

MarketCartPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await checkoutGate();
  if (gate) return gate;
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  return { props: { automaticTax: (await getMarketFlags()).automaticTax } };
};

export default MarketCartPage;
