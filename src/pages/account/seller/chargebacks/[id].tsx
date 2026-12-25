import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { SimulatedBadge, When, apiRequest, fmtCents } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, withSeller } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { reasonText, sellerChargebackStatusText, sellerOutcomeText } from "@/lib/market/chargeback-text";
import { loadSellerChargeback, type SellerChargeback } from "@/lib/market/chargeback-views";
import { SELLER_EVIDENCE } from "@/lib/market/evidence";
import { sellerOrderPath } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

const link = "font-semibold text-navy underline underline-offset-2";

const SellerChargebackPage: NextPageWithLayout<{ c: SellerChargeback }> = ({ c }) => {
  const status = sellerChargebackStatusText(c);
  const outcome = sellerOutcomeText(c, fmtCents(c.paysCents ?? 0));
  return (
    <SellerShell title="Bank dispute" tab="Bank dispute" isTest={c.isTest}>
      <p className="mt-2 flex flex-wrap gap-4 text-sm">
        <Link href={withSeller("/account/seller/chargebacks", c.sellerId)} className={link}>All bank disputes</Link>
        <Link href={sellerOrderPath(c.subOrderId)} className={link}>See the order</Link>
      </p>
      <section className={sellerCard + " mt-4"} aria-labelledby="dispute-title" data-testid="seller-chargeback-summary">
        <p className="flex flex-wrap items-center gap-2"><StatusChip tone={status.tone}>{status.text}</StatusChip>{c.simulated && <SimulatedBadge />}</p>
        <h2 id="dispute-title" className="mt-2 font-display text-2xl font-normal text-navy">{reasonText(c.reason)}</h2>
        <p className="mt-1 text-sm text-ink-soft">{c.items}. Opened <When value={c.createdAt} time />.</p>
        <dl className="mt-4 grid gap-4 text-ink sm:grid-cols-2">
          <div><dt className="text-sm text-ink-soft">Disputed amount</dt><dd className="font-semibold tabular-nums">{c.amountCents === null ? "Being worked out" : fmtCents(c.amountCents)}</dd></div>
          {c.sellerDueAt && <div data-testid="seller-due"><dt className="text-sm text-ink-soft">Tell us what you know by</dt><dd className="font-semibold"><When value={c.sellerDueAt} time /></dd></div>}
        </dl>
        <p className="mt-4 text-ink" data-testid="seller-outcome">{outcome ?? "Your payout for this order is on hold while the bank decides. That can take a few months."}</p>
      </section>
      {(c.canAnswer || c.text) && <Answer c={c} />}
    </SellerShell>
  );
};

function Answer({ c }: { c: SellerChargeback }) {
  const router = useRouter();
  const [text, setText] = useState(c.text ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const r = await apiRequest(withSeller("/api/market/seller/chargebacks/" + encodeURIComponent(c.id) + "/evidence", c.sellerId), { method: "POST", body: { text } });
    if (r.ok) await router.replace(router.asPath, undefined, { scroll: false });
    setResult(r.ok ? { ok: true, text: "Thanks. Our team has it and decides what goes to the bank." } : { ok: false, text: r.error });
    setBusy(false);
  }

  return (
    <section className={sellerCard + " mt-6"} aria-labelledby="answer-title" data-testid="seller-evidence">
      <h2 id="answer-title" className="font-bold text-navy">What you know about it</h2>
      {c.canAnswer ? (
        <form onSubmit={send} className="mt-3">
          <label className="block">
            <span className={sellerLabel}>Tell us what happened with this order</span>
            <textarea className={sellerInput} rows={8} maxLength={SELLER_EVIDENCE.max} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} />
          </label>
          <p className={sellerHelp}>When it shipped, what the buyer wrote to you and anything else that shows they got what they paid for. You can change this until the time above.</p>
          <button type="submit" className={sellerPrimaryBtn + " mt-3"} disabled={busy || text.trim().length < SELLER_EVIDENCE.min}>{busy ? "Sending..." : c.text ? "Update what you told us" : "Send it to our team"}</button>
        </form>
      ) : <p className="mt-2 whitespace-pre-wrap break-words text-ink">{c.text}</p>}
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
    </section>
  );
}

SellerChargebackPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// A dispute about another seller is a 404. No marketplace switch: it's about an order that already happened.
export const getServerSideProps: GetServerSideProps<{ c: SellerChargeback }> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 64) : "";
  const c = await loadSellerChargeback(id, { userId: session.user.id, sellerId: typeof ctx.query.sellerId === "string" ? ctx.query.sellerId : undefined });
  return c ? { props: { c } } : { notFound: true };
};

export default SellerChargebackPage;
