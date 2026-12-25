import Link from "next/link";
import type { GetServerSideProps } from "next";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { AcceptButton, CancelOrder, TrackingForm } from "@/components/market/SellerOrderActions";
import { SellerShell, sellerCard, withSeller } from "@/components/market/seller-ui";
import { DELIVERED_BY_TEXT, HANDLING_TEXT, sellerPartStatusText } from "@/lib/market/order-text";
import { loadSellerOrderPage, type SellerOrder } from "@/lib/market/seller-orders";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  order: SellerOrder;
}

const SellerOrderPage: NextPageWithLayout<Props> = ({ order: o }) => {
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

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          <section className={sellerCard} aria-labelledby="items-title">
            <h2 id="items-title" className="font-bold text-navy">What was ordered</h2>
            <ul className="mt-3 divide-y divide-navy/10">
              {o.lines.map((l) => (
                <li key={l.id} className="flex justify-between gap-4 py-2 text-ink">
                  <span>{l.quantity} x {l.titleSnapshot}{l.skuSnapshot && <span className="block text-xs text-ink-soft">SKU {l.skuSnapshot}</span>}</span>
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
                {o.payoutEligibleAt && <p className="mt-1 text-sm text-ink-soft">Your payout wait ends <When value={o.payoutEligibleAt} />.</p>}
              </div>
            )}
          </section>
        </div>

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
    </SellerShell>
  );
};

SellerOrderPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// No marketplace switch: a seller keeps their orders when it's off. Another seller's order is a 404.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerOrderPage(ctx);
  if ("stop" in r) return r.stop;
  return { props: { order: JSON.parse(JSON.stringify(r.order)) } };
};

export default SellerOrderPage;
