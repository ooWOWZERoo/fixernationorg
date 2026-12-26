import Head from "next/head";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { apiRequest, DraftBadge, SimulatedBadge } from "@/components/admin/market/ui";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { QuoteTotals, cartCard, cartPrimary, taxNoteFor } from "@/components/market/QuoteSummary";
import { ReturnTermsText } from "@/components/market/ReturnTerms";
import { Breadcrumbs, FOCUS, SECTION } from "@/components/market/Storefront";
import { useMarketCart } from "@/components/market/useMarketCart";
import { useMarketQuote } from "@/components/market/useMarketQuote";
import { authOptions } from "@/lib/auth";
import { isSimulatedGateway } from "@/lib/market/connect";
import { buyerTermsUsable, latestBuyerTerms } from "@/lib/market/documents";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { getMarketFlags } from "@/lib/market/flags";
import { checkoutGate } from "@/lib/market/gate";
import { formatCents } from "@/lib/market/terms-form";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  automaticTax: boolean;
  simulated: boolean;
  /** Null when there are no terms a buyer can agree to, which closes checkout. */
  terms: { id: string; version: number; title: string; body: string; bodyHash: string; draft: boolean } | null;
}

const MarketCheckoutPage: NextPageWithLayout<Props> = ({ automaticTax, simulated, terms }) => {
  const cart = useMarketCart();
  const [codeText, setCodeText] = useState("");
  const [code, setCode] = useState("");
  const { quote, error, loading, reload } = useMarketQuote(cart, code);
  const [agreed, setAgreed] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  const empty = cart.ready && cart.items.length === 0;
  const codeBad = quote?.promoProblem ?? null;
  // A typed code that was never applied would be a nasty surprise on the payment page.
  const codeWaiting = codeText.trim() !== code;
  const canPay = Boolean(terms && quote?.totals && !codeBad && !codeWaiting && agreed && !loading && !paying);

  function applyCode(e: FormEvent) {
    e.preventDefault();
    setCode(codeText.trim());
  }

  async function pay() {
    if (!terms || !quote?.totals || !canPay) return;
    setPaying(true);
    setPayError(null);
    const res = await apiRequest<{ url: string }>("/api/market/checkout/session", {
      method: "POST",
      body: { items: cart.items, ...(code ? { promoCode: code } : {}), expectedTotalCents: quote.totals.totalCents, expectedReturnsHash: quote.returnsHash, termsDocumentId: terms.id, termsBodyHash: terms.bodyHash, agreed },
    });
    if (res.ok) {
      window.location.assign(res.data.url);
      return; // Stay busy until the browser leaves, so nobody pays twice.
    }
    setPayError(res.error);
    setPaying(false);
    reload();
  }

  return (
    <div className={SECTION + " py-10"}>
      <Head>
        <title>Checkout | Fixer Market</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <Breadcrumbs items={[{ label: "Fixer Market", href: "/market" }, { label: "Your cart", href: "/market/cart" }, { label: "Checkout" }]} />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <h1 className="font-display text-4xl text-navy">Checkout</h1>
        {simulated && <SimulatedBadge />}
      </div>
      {simulated && <p className="mt-2 text-ink-soft">This is a test site. No card is charged here.</p>}

      {!cart.ready && <p role="status" className="mt-8 text-ink-soft">Loading your cart...</p>}
      {empty && (
        <p className="mt-8 text-ink">
          Your cart is empty. <Link href="/market" className={"font-bold text-navy underline underline-offset-2 " + FOCUS}>Browse Fixer Market</Link>
        </p>
      )}

      {cart.ready && !empty && (
        <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          <div className="space-y-6">
            <section aria-labelledby="items-heading" className={cartCard}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 id="items-heading" className="font-display text-2xl text-navy">What you&apos;re buying</h2>
                <Link href="/market/cart" className={"text-sm font-bold text-navy underline underline-offset-2 " + FOCUS}>Change</Link>
              </div>
              <ul className="mt-3 divide-y divide-navy/10">
                {quote?.lines.map((l) => (
                  <li key={l.variantId} className="py-3">
                    <div className="flex justify-between gap-4">
                      <span className="text-ink">
                        <span className="font-semibold">{l.title ?? "Item no longer for sale"}</span>
                        {l.option && " (" + l.option + ")"} x {l.quantity}
                        {l.sellerName && <span className="block text-sm text-ink-soft">From {l.sellerName}</span>}
                      </span>
                      {l.grossCents !== null && <span className="tabular-nums text-ink">{formatCents(l.grossCents)}</span>}
                    </div>
                    {l.returns && <ReturnTermsText returns={l.returns} className="mt-1 text-sm text-ink-soft" />}
                    {l.problem && <p className="mt-1 text-sm font-semibold text-red-700"><span aria-hidden="true">! </span>{l.problem}</p>}
                  </li>
                ))}
              </ul>
              {!quote && <p role="status" className="mt-3 text-ink-soft">{loading ? "Checking prices..." : "We couldn't load your items."}</p>}
              <p className="mt-3 text-sm text-ink-soft">You&apos;ll type your shipping address on the payment page. We ship within the US only.</p>
            </section>

            <section aria-labelledby="terms-heading" className={cartCard}>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="terms-heading" className="font-display text-2xl text-navy">{terms?.title ?? "Buyer terms"}</h2>
                {terms?.draft && <DraftBadge />}
              </div>
              {terms ? (
                <>
                  <div tabIndex={0} role="region" aria-label="Buyer terms text" className={"mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-navy/10 p-4 text-sm leading-relaxed text-ink " + FOCUS}>{terms.body}</div>
                  <label className="mt-4 flex items-start gap-3 text-ink">
                    <input type="checkbox" required checked={agreed} disabled={paying} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-4 w-4" />
                    <span>I&apos;ve read version {terms.version} of the buyer terms and I agree to them.</span>
                  </label>
                  <p className="mt-2 text-xs text-ink-soft">We save the version you agreed to with your order, plus the time, your IP address and your browser type.</p>
                </>
              ) : (
                <p className="mt-3 text-ink">You can&apos;t pay yet because the buyer terms aren&apos;t ready. Your cart will still be here.</p>
              )}
            </section>
          </div>

          <section aria-labelledby="summary-heading" className={cartCard + " h-fit"}>
            <h2 id="summary-heading" className="font-display text-2xl text-navy">Order summary</h2>
            <form onSubmit={applyCode} className="mt-4">
              <label htmlFor="promo" className="block text-sm font-bold text-navy">Promo code (optional)</label>
              <div className="mt-1 flex gap-2">
                <input
                  id="promo" value={codeText} maxLength={40} autoComplete="off" disabled={paying} onChange={(e) => setCodeText(e.target.value)}
                  aria-describedby="promo-note" aria-invalid={codeBad !== null}
                  className={"min-w-0 flex-1 rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-ink " + FOCUS}
                />
                <button type="submit" disabled={!codeWaiting || paying} className={"rounded-lg border-2 border-navy px-4 py-2 text-sm font-bold text-navy disabled:cursor-not-allowed disabled:opacity-50 " + FOCUS}>{codeText.trim() === "" && code !== "" ? "Remove" : "Apply"}</button>
              </div>
              <p id="promo-note" role="status" className={"mt-1 text-sm font-semibold " + (codeBad ? "text-red-700" : "text-forest")}>
                {codeWaiting ? "" : codeBad ?? (quote?.promoCode ? quote.promoCode + " applied." : "")}
              </p>
            </form>

            <div className="mt-4" aria-live="polite" aria-busy={loading}>
              {quote?.totals ? (
                <QuoteTotals totals={quote.totals} taxNote={taxNoteFor(automaticTax)} />
              ) : (
                <p className={quote?.problem || error ? "font-semibold text-red-700" : "text-ink-soft"}>
                  {error ?? quote?.problem ?? (loading ? "Checking prices..." : "Go back to your cart to fix the items marked in red.")}
                </p>
              )}
            </div>
            {payError && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-red-800">{payError}</p>}
            <button type="button" onClick={pay} disabled={!canPay} aria-describedby="pay-note" className={cartPrimary + " mt-5"}>{paying ? "Opening the payment page..." : "Continue to payment"}</button>
            <p id="pay-note" className="mt-3 text-sm text-ink-soft">
              {terms && !agreed ? "Tick the box under the buyer terms first. " : codeWaiting ? "Apply or clear your promo code first. " : ""}
              You pay by card on Stripe. We don&apos;t see your card number.
            </p>
          </section>
        </div>
      )}
    </div>
  );
};

MarketCheckoutPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const gate = await checkoutGate();
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=%2Fmarket%2Fcheckout", permanent: false } };
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const [doc, flags, simulated] = await Promise.all([latestBuyerTerms(), getMarketFlags(), isSimulatedGateway()]);
  return {
    props: {
      automaticTax: flags.automaticTax,
      simulated,
      terms: doc && buyerTermsUsable(doc) ? { id: doc.id, version: doc.version, title: doc.title, body: doc.body, bodyHash: doc.bodyHash, draft: isDraftLabelled(doc.body) } : null,
    },
  };
};

export default MarketCheckoutPage;
