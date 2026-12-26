import Link from "next/link";
import type { GetServerSideProps } from "next";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ReturnTermsText } from "@/components/market/ReturnTerms";
import { AcceptButton, CancelOrder, TrackingForm } from "@/components/market/SellerOrderActions";
import { SellerShell, sellerCard, withSeller } from "@/components/market/seller-ui";
import { caseStatusText, sellerCasePath } from "@/lib/market/case-text";
import { loadOrderCases, type OrderCases } from "@/lib/market/case-views";
import { isMarketEnabled } from "@/lib/market/flags";
import { DELIVERED_BY_TEXT, HANDLING_TEXT, SELLER_HOLD_TEXT, SELLER_RESERVE_TEXT, SELLER_WAIT_TEXT, sellerPartStatusText, sellerReserveEstimateText } from "@/lib/market/order-text";
import { loadSellerOrderPage, type SellerOrder } from "@/lib/market/seller-orders";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  order: SellerOrder;
  /** Empty while the marketplace is off, because cases can't be opened then. */
  cases: OrderCases;
}

const SellerOrderPage: NextPageWithLayout<Props> = ({ order: o, cases }) => {
  const status = sellerPartStatusText(o.status);
  const handling = o.handling === "due_soon" || o.handling === "late" ? HANDLING_TEXT[o.handling] : null;
  const toShip = o.status === "PAID" || o.status === "ACCEPTED";
  const ended = o.status === "CANCELED" || o.status === "REFUNDED";
  return (
    <SellerShell title="Order" tab="Order" isTest={o.seller.isTest}>
      <p className="mt-2 text-sm"><Link href={withSeller("/account/seller/orders", o.seller.id)} className="font-semibold text-navy underline underline-offset-2">All orders</Link></p>

      <div className={`${sellerCard} mt-4`} data-testid="seller-order-summary">
        <p className="flex flex-wrap items-center gap-2">
          <span data-testid="order-status"><StatusChip tone={status.tone}>{status.text}</StatusChip></span>
          {handling && <span data-testid="handling-chip"><StatusChip tone={handling.tone}>{handling.text}</StatusChip></span>}
          {o.simulated && <SimulatedBadge />}
        </p>
        <p className="mt-2 text-sm text-ink-soft">Paid <When value={o.paidAt} time />{o.handlingDays ? ". You told buyers you ship within " + o.handlingDays + (o.handlingDays === 1 ? " day." : " days.") : "."}</p>
        <p className="mt-1 break-all text-xs text-ink-soft">Order part {o.id}</p>
      </div>

      {o.suspended && (
        <p role="note" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="suspended-note">
          Your seller account is suspended. You can still send orders you&apos;ve already been paid for. Payouts wait until your account is active again.
        </p>
      )}
      {!o.canAct && <p role="note" className="mt-4 rounded-xl border border-navy/10 bg-cream-panel px-4 py-3 text-sm text-ink">This seller account isn&apos;t active, so this order can&apos;t be changed here.</p>}

      {cases.length > 0 && (
        <section className={`${sellerCard} mt-4`} aria-labelledby="cases-title" data-testid="order-cases">
          <h2 id="cases-title" className="font-bold text-navy">Cases on this order</h2>
          <ul className="mt-3 space-y-2">
            {cases.map((c) => {
              const s = caseStatusText("SELLER", c.status);
              return <li key={c.id} className="flex flex-wrap items-center gap-2 text-ink"><StatusChip tone={s.tone}>{s.text}</StatusChip><Link href={sellerCasePath(c.id)} className="font-semibold text-navy underline underline-offset-2">{c.title}</Link></li>;
            })}
          </ul>
        </section>
      )}

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          <section className={sellerCard} aria-labelledby="items-title">
            <h2 id="items-title" className="font-bold text-navy">What was ordered</h2>
            <ul className="mt-3 divide-y divide-navy/10">
              {o.lines.map((l) => (
                <li key={l.id} className="flex justify-between gap-4 py-2 text-ink">
                  <span>{l.quantity} x {l.titleSnapshot}{l.skuSnapshot && <span className="block text-xs text-ink-soft">SKU {l.skuSnapshot}</span>}{l.returns && <ReturnTermsText returns={l.returns} className="mt-1 text-sm text-ink-soft" />}</span>
                  <span className="tabular-nums">{fmtCents(l.grossCents)}</span>
                </li>
              ))}
              <li className="flex justify-between gap-4 py-2 text-ink"><span>Shipping the buyer paid</span><span className="tabular-nums">{o.shippingCents === 0 ? "Free" : fmtCents(o.shippingCents)}</span></li>
              {o.refundedCents > 0 && <li className="flex justify-between gap-4 py-2 font-semibold text-ink" data-testid="seller-refunded"><span>Refunded, before tax</span><span className="tabular-nums">{fmtCents(o.refundedCents)}</span></li>}
            </ul>
          </section>

          <section className={sellerCard} aria-labelledby="ship-title" data-testid="seller-order-actions">
            <h2 id="ship-title" className="font-bold text-navy">{toShip ? "Ship this order" : o.status === "SHIPPED" ? "On its way" : ended ? "What happened" : "Delivery"}</h2>
            {toShip && o.canAct && (
              <div className="mt-4 space-y-6">
                {o.status === "PAID" && <AcceptButton id={o.id} />}
                <div>
                  <p className="mb-3 text-sm text-ink-soft">Add the carrier and tracking number when you hand the order over. Every order needs both, and the buyer can see them.</p>
                  <TrackingForm id={o.id} mode="ship" initial={{ carrier: "USPS", otherCarrier: "", trackingNumber: "" }} />
                </div>
                {o.canCancel && (
                  <div className="border-t border-navy/10 pt-5">
                    <p className="mb-3 text-sm text-ink-soft">Can&apos;t send it? Cancel the order so the buyer gets their money back.</p>
                    <CancelOrder id={o.id} carriesCardFee={o.carriesCardFee} />
                  </div>
                )}
              </div>
            )}
            {toShip && !o.canAct && <p className="mt-2 text-sm text-ink-soft">Not shipped yet.</p>}
            {o.status === "SHIPPED" && (
              <>
                <p className="mt-2 text-ink" data-testid="shipped-details">
                  Shipped <When value={o.shippedAt} time /> with {o.carrier}. Tracking number <span className="break-all font-semibold">{o.trackingNumber}</span>.
                </p>
                {o.canAct && o.canCorrect && (
                  <details className="mt-4">
                    <summary className="cursor-pointer text-sm font-semibold text-navy">Fix the tracking details</summary>
                    <p className="mb-3 mt-2 text-sm text-ink-soft">You can change these until the order is delivered. We keep a record of every change.</p>
                    <TrackingForm id={o.id} mode="correct" initial={{ ...o.saved, trackingNumber: o.trackingNumber ?? "" }} />
                  </details>
                )}
              </>
            )}
            {ended && <p className="mt-2 text-ink" data-testid="ended-details">{o.status === "CANCELED" ? <>You canceled this order on <When value={o.canceledAt} />. Don&apos;t send it.</> : <>We refunded the buyer in full.{!o.shippedAt && " Don't send it."}</>}</p>}
            {(o.status === "DELIVERED" || o.status === "COMPLETED") && (
              <div className="mt-2 text-ink" data-testid="delivered-details">
                <p>Delivered <When value={o.deliveredAt} />. {o.deliveredBy && DELIVERED_BY_TEXT[o.deliveredBy]}</p>
                {o.carrier && <p className="mt-1 text-sm text-ink-soft">Shipped with {o.carrier}, tracking number <span className="break-all">{o.trackingNumber}</span>.</p>}
              </div>
            )}
          </section>
        </div>

        <div className="space-y-6">
        <Money money={o.money} />

        <section className={sellerCard} aria-labelledby="address-title" data-testid="delivery-address">
          <h2 id="address-title" className="font-bold text-navy">Deliver to</h2>
          {o.address.length > 0 ? (
            <address className="mt-2 not-italic text-ink">{o.address.map((line, i) => <span key={i} className="block">{line}</span>)}</address>
          ) : (
            <p className="mt-2 text-sm text-ink-soft">{o.simulated ? "This is a test order, so there's no real address." : "We don't have a delivery address for this order. Get in touch with us before you ship it."}</p>
          )}
          <p className="mt-3 text-xs text-ink-soft">Only use this address to send this order.</p>
        </section>
        </div>
      </div>
    </SellerShell>
  );
};

function Money({ money: m }: { money: SellerOrder["money"] }) {
  const quiet = "mt-1 text-sm text-ink-soft";
  return (
    <section className={sellerCard} aria-labelledby="money-title" data-testid="seller-part-money">
      <h2 id="money-title" className="font-bold text-navy">Your payout</h2>
      <dl className="mt-3 space-y-4">
        {m.sentCents > 0 && <div><dt className="text-sm text-ink-soft">Sent to you</dt><dd className="font-bold tabular-nums text-ink">{fmtCents(m.sentCents)}</dd></div>}
        {m.owedCents > 0 && (
          <div data-testid="money-to-come">
            <dt className="text-sm text-ink-soft">{m.wait === "on_hold" ? "On hold" : "Still to come"}</dt>
            <dd>
              <p className="font-bold tabular-nums text-ink">{fmtCents(m.owedCents)}</p>
              {m.feePending && <p className={quiet}>Stripe&apos;s card fee still comes off this.</p>}
              {m.wait === "on_hold" && m.holds.map((h) => <p key={h} className={quiet}>{SELLER_HOLD_TEXT[h]}</p>)}
              {m.wait === "waiting" && m.payoutEligibleAt && <p className={quiet}>Your payout wait ends <When value={m.payoutEligibleAt} />.</p>}
              <p className={quiet}>{SELLER_WAIT_TEXT[m.wait]}</p>
              {m.reserveEstimate && <p className={quiet} data-testid="reserve-estimate">{sellerReserveEstimateText(m.reserveEstimate)}</p>}
            </dd>
          </div>
        )}
        {m.reserve && (
          <div data-testid="money-reserve">
            <dt className="text-sm text-ink-soft">In your reserve until <When value={m.reserve.releaseAt} /></dt>
            <dd>
              <p className="font-bold tabular-nums text-ink">{fmtCents(m.reserve.cents)}</p>
              <p className={quiet}>{SELLER_RESERVE_TEXT}</p>
              {m.wait === "on_hold" && m.owedCents <= 0 && m.holds.map((h) => <p key={h} className={quiet}>{SELLER_HOLD_TEXT[h]} The reserve stays where it is until that&apos;s settled.</p>)}
            </dd>
          </div>
        )}
        {m.owedCents < 0 && (
          <div>
            <dt className="text-sm text-ink-soft">You owe us</dt>
            <dd><p className="font-bold tabular-nums text-ink">{fmtCents(-m.owedCents)}</p><p className={quiet}>This comes from a refund or a lost bank dispute on this order. We take it out of your next payout.</p></dd>
          </div>
        )}
      </dl>
      {m.sentCents <= 0 && m.owedCents === 0 && !m.reserve && <p className={quiet}>There&apos;s nothing to pay on this order.</p>}
    </section>
  );
}

SellerOrderPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// No marketplace switch: a seller keeps their orders when it's off. Another seller's order is a 404.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerOrderPage(ctx);
  if ("stop" in r) return r.stop;
  const cases = (await isMarketEnabled()) ? await loadOrderCases({ subOrderId: r.order.id }) : [];
  return { props: { order: JSON.parse(JSON.stringify(r.order)), cases } };
};

export default SellerOrderPage;
