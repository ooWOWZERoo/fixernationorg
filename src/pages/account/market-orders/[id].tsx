import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { apiRequest, fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { BuyerReceivedButton } from "@/components/market/BuyerReceivedButton";
import { sellerCard, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { useMarketCart } from "@/components/market/useMarketCart";
import { authOptions } from "@/lib/auth";
import { buyerCasePath, caseStatusText } from "@/lib/market/case-text";
import { loadOrderCases, type OrderCases } from "@/lib/market/case-views";
import { BUYER_BANK_TEXT } from "@/lib/market/chargeback-text";
import { isMarketEnabled } from "@/lib/market/flags";
import { finishOnView } from "@/lib/market/order-check";
import { orderStatusText, partStatusText } from "@/lib/market/order-text";
import { loadBuyerOrder, type BuyerOrder } from "@/lib/market/order-views";
import { loadSimulatedGateway } from "@/lib/market/simulate-payment";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  order: BuyerOrder;
  /** Back from the payment page just now. Only changes the words: Stripe decides whether it's paid. */
  returned: boolean;
  /** False when Stripe couldn't be asked. */
  checked: boolean;
  canSimulate: boolean;
  /** Null while the marketplace is off, and until the order is paid. */
  cases: OrderCases | null;
}

function headline({ order, returned, checked, canSimulate }: Props): { title: string; text: React.ReactNode } {
  if (order.late) return { title: "Your payment came in too late", text: "This order had already ended, so it won't ship. Our team has been told, and they'll look at your refund." };
  if (order.checking) return { title: "We're checking your order", text: "We've received your payment and are checking your order. You don't need to do anything, and please don't pay again." };
  switch (order.status) {
    case "PENDING":
      if (canSimulate) return { title: "Your test order is ready to pay", text: <>We&apos;re holding its items until <When value={order.expiresAt} time />.</> };
      if (!checked) return { title: "We couldn't check your payment", text: "If you paid, your money is safe with Stripe and this page will catch up. Reload it in a few minutes. Please don't pay again." };
      if (returned) return { title: "Your payment isn't confirmed yet", text: "This usually takes a few seconds. Reload the page in a moment. Please don't pay again if you already have." };
      return { title: "This order isn't paid", text: <>We&apos;re holding your items until <When value={order.expiresAt} time />. After that the order ends by itself, and you can start again from your cart.</> };
    case "PAID":
      return returned ? { title: "Thanks for your order", text: "Your payment went through. We've emailed you a copy." } : { title: "Your order", text: <>Paid on <When value={order.paidAt} />.</> };
    case "EXPIRED":
      return { title: "This order ended", text: "It wasn't paid in time, so the items went back on sale. You haven't been charged." };
    case "CANCELED":
      return { title: "This order was canceled", text: "You haven't been charged." };
    case "REFUNDED":
      return { title: "This order was refunded", text: "We've sent your money back to the card you paid with. Your bank may take a few days to show it." };
    default:
      return { title: "Part of this order was refunded", text: "We've sent that money back to the card you paid with. Your bank may take a few days to show it." };
  }
}

const MarketOrderPage: NextPageWithLayout<Props> = (props) => {
  const { order, returned, canSimulate } = props;
  const router = useRouter();
  const cart = useMarketCart();
  const status = orderStatusText(order.status, order.late, order.checking);
  const { title, text } = headline(props);
  const justPaid = returned && order.status === "PAID";
  // The address keeps its ?checkout=success, so remember that this order was already taken out of the cart.
  const { ready, setQuantity } = cart;
  useEffect(() => {
    if (!justPaid || !ready) return;
    const key = "fno-market-order-done-" + order.id;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      return;
    }
    for (const p of order.parts) for (const l of p.lines) if (l.variantId) setQuantity(l.variantId, 0);
  }, [justPaid, ready, setQuantity, order]);

  return (
    <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
      <Head>
        <title>Your order | Fixer Market</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <AccountNav />
      <p className="mt-6 text-sm"><Link href="/account/market-orders" className="font-semibold text-navy underline underline-offset-2">All market orders</Link></p>

      <div className={sellerCard + " mt-4"} data-testid="order-summary">
        <p className="flex flex-wrap items-center gap-2">
          <StatusChip tone={status.tone}>{status.text}</StatusChip>
          {order.simulated && <SimulatedBadge />}
        </p>
        <h1 className="mt-2 font-display text-3xl font-normal text-navy">{title}</h1>
        <p className="mt-2 text-ink">{text}</p>
        {order.withBank && <p role="note" className="mt-3 rounded-xl border border-navy/10 bg-cream-panel px-4 py-3 font-semibold text-ink" data-testid="with-bank">{BUYER_BANK_TEXT}</p>}
        <p className="mt-2 break-all text-sm text-ink-soft">Order {order.id}, placed <When value={order.createdAt} /></p>
        {order.status === "PENDING" && !canSimulate && (
          <button type="button" className={sellerPrimaryBtn + " mt-4"} onClick={() => router.replace(router.asPath)}>Check again</button>
        )}
        {canSimulate && <SimulatePayment orderId={order.id} />}
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-4">
          {order.parts.map((p) => {
            const part = partStatusText(p.status);
            return (
              <section key={p.id} className={sellerCard} aria-label={"From " + p.seller} data-testid="order-part">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-bold text-navy">From {p.seller}</h2>
                  {/* For a late order, or one we're checking, the note at the top says it all. */}
                  {!order.late && !order.checking && <StatusChip tone={part.tone}>{part.text}</StatusChip>}
                </div>
                <ul className="mt-3 divide-y divide-navy/10">
                  {p.lines.map((l) => (
                    <li key={l.id} className="flex justify-between gap-4 py-2 text-ink">
                      <span>{l.quantity} x {l.titleSnapshot}</span>
                      <span className="tabular-nums">{fmtCents(l.grossCents)}</span>
                    </li>
                  ))}
                  <li className="flex justify-between gap-4 py-2 text-ink">
                    <span>Shipping</span>
                    <span className="tabular-nums">{p.shippingCents === 0 ? "Free" : fmtCents(p.shippingCents)}</span>
                  </li>
                </ul>
                <Delivery part={p} orderId={order.id} />
              </section>
            );
          })}
          {props.cases && <Problems orderId={order.id} cases={props.cases} />}
        </div>

        <section className={sellerCard} aria-labelledby="totals-title">
          <h2 id="totals-title" className="font-bold text-navy">Total</h2>
          <dl className="mt-2 text-ink">
            <Row label="Items" cents={order.subtotalCents} />
            <Row label="Shipping" cents={order.shippingCents} />
            {order.discountCents > 0 && <Row label={"Discount" + (order.promoCode ? " (" + order.promoCode + ")" : "")} cents={-order.discountCents} />}
            {order.taxCalculated && order.paidAt && <Row label="Sales tax" cents={order.taxCents} />}
            <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-navy/10 pt-3 text-navy">
              <dt className="font-bold">{order.status === "PENDING" && !order.checking ? "To pay, before tax" : "Total"}</dt>
              <dd className="font-display text-3xl tabular-nums">{fmtCents(order.totalCents)}</dd>
            </div>
            {order.refundedCents > 0 && <div data-testid="refunded"><Row label="Refunded" cents={order.refundedCents} /></div>}
          </dl>
        </section>
      </div>
    </section>
  );
};

function Problems({ orderId, cases }: { orderId: string; cases: OrderCases }) {
  return (
    <section className={sellerCard} aria-labelledby="problems-title" data-testid="order-cases">
      <h2 id="problems-title" className="font-bold text-navy">Something not right?</h2>
      {cases.length > 0 && (
        <ul className="mt-3 space-y-2">
          {cases.map((c) => {
            const s = caseStatusText("BUYER", c.status);
            return <li key={c.id} className="flex flex-wrap items-center gap-2 text-ink"><StatusChip tone={s.tone}>{s.text}</StatusChip><Link href={buyerCasePath(c.id)} className="font-semibold text-navy underline underline-offset-2">Your case about {c.title}</Link></li>;
          })}
        </ul>
      )}
      <Link href={"/account/market-cases/new?order=" + encodeURIComponent(orderId)} className={sellerQuietBtn + " mt-3"}>Return or report a problem</Link>
    </section>
  );
}

function Row({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="flex justify-between gap-4 py-1.5">
      <dt>{label}</dt>
      <dd className="tabular-nums">{fmtCents(cents)}</dd>
    </div>
  );
}

function Delivery({ part: p, orderId }: { part: BuyerOrder["parts"][number]; orderId: string }) {
  if (p.shippedAt) {
    return (
      <div data-testid="delivery">
        <p className="mt-3 text-sm text-ink">
          {p.deliveredAt ? "Delivered " : "Shipped "}<When value={p.deliveredAt ?? p.shippedAt} />
          {p.trackingNumber && <> with {p.carrier}, tracking number <span className="break-all font-semibold" data-testid="tracking-number">{p.trackingNumber}</span></>}
        </p>
        {p.status === "SHIPPED" && <BuyerReceivedButton orderId={orderId} subOrderId={p.id} />}
      </div>
    );
  }
  if (p.status !== "PAID" && p.status !== "ACCEPTED") return null;
  return (
    <p className="mt-3 text-sm text-ink-soft">
      {p.status === "ACCEPTED" ? "The seller is getting this ready. " : ""}{p.handlingDays ? "This seller usually ships within " + p.handlingDays + (p.handlingDays === 1 ? " day. " : " days. ") : ""}Tracking will show up here once it ships.
    </p>
  );
}

function SimulatePayment({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [feePending, setFeePending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/market/orders/" + encodeURIComponent(orderId) + "/simulate-payment", { method: "POST", body: { feePending } });
    if (r.ok) await router.replace("/account/market-orders/" + encodeURIComponent(orderId) + "?checkout=success");
    else setError(r.error);
    setBusy(false);
  }

  return (
    <div className="mt-5 rounded-xl border border-dashed border-violet-300 bg-violet-50 p-4" data-testid="simulate-payment">
      <h2 className="font-bold text-violet-950">This is a test order</h2>
      <p className="mt-1 text-sm text-violet-950">There&apos;s no real payment page here. This button acts as if you paid by card. No money moves.</p>
      <label className="mt-3 flex items-start gap-2 text-sm text-violet-950">
        <input type="checkbox" className="mt-0.5" checked={feePending} onChange={(e) => setFeePending(e.target.checked)} />
        Leave the Stripe fee pending, as it often is for the first hour
      </label>
      <button type="button" className={sellerQuietBtn + " mt-3"} onClick={pay} disabled={busy}>{busy ? "Paying..." : "Simulate payment"}</button>
      {error && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}
    </div>
  );
}

MarketOrderPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Where Stripe sends the buyer after paying, and where they come back to later. Works with the marketplace off.
// Nothing in the address is believed: the order must be theirs, and Stripe is asked about the payment.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 100) : "";
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  // Before Stripe is asked anything, so nobody can set off work on somebody else's order.
  if (!(await loadBuyerOrder(id, userId))) return { notFound: true };
  const returned = ctx.query.checkout === "success";
  const checked = await finishOnView(id, returned);
  const order = await loadBuyerOrder(id, userId);
  if (!order) return { notFound: true };
  const canSimulate = order.simulated && order.status === "PENDING" && !order.checking && (await loadSimulatedGateway()) !== null;
  const cases = order.paidAt && (await isMarketEnabled()) ? await loadOrderCases({ orderId: id, buyerId: userId }) : null;
  return { props: { order, returned, checked, canSimulate, cases } };
};

export default MarketOrderPage;
