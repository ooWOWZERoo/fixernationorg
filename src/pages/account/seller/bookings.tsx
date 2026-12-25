import Link from "next/link";
import type { GetServerSideProps } from "next";
import { fmtCents, SimulatedBadge } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerQuietBtn, withSeller } from "@/components/market/seller-ui";
import { SELLER_BOOKINGS_PATH, bookingStatusText } from "@/lib/market/booking-text";
import { loadBookingsSummary, loadSellerBookings, type BookingsView, type SellerBookings } from "@/lib/market/booking-views";
import { marketGate } from "@/lib/market/gate";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  name: string;
  isTest: boolean;
  view: BookingsView;
  page: number;
  data: SellerBookings;
}

const tabCls = (on: boolean) =>
  `rounded-lg border px-3 py-2 text-sm font-semibold no-underline ${on ? "border-navy bg-navy text-white hover:text-white" : "border-navy/20 bg-white text-navy hover:border-navy/40"}`;

const SellerBookingsPage: NextPageWithLayout<Props> = ({ sellerId, name, isTest, view, page, data }) => {
  const { summary } = data;
  const href = (v: BookingsView, p = 1) => withSeller(SELLER_BOOKINGS_PATH, sellerId) + "&view=" + v + (p > 1 ? "&page=" + p : "");
  return (
    <SellerShell title="Bookings" tab="Bookings" isTest={isTest}>
      <p className="mt-2 text-sm text-ink-soft">Bookings for {name}. Each one shows up here once the buyer has paid the deposit.</p>
      <nav aria-label="Which bookings" className="mt-5 flex flex-wrap gap-2">
        <Link href={href("upcoming")} className={tabCls(view === "upcoming")} aria-current={view === "upcoming" ? "page" : undefined}>Coming up ({summary.upcoming})</Link>
        <Link href={href("all")} className={tabCls(view === "all")} aria-current={view === "all" ? "page" : undefined}>All bookings ({summary.total})</Link>
      </nav>

      {data.bookings.length === 0 ? (
        <div className={`${sellerCard} mt-5`} data-testid="no-bookings">
          <p className="font-bold text-navy">{view === "upcoming" ? "Nothing coming up" : "No bookings yet"}</p>
          <p className="mt-1 text-sm text-ink-soft">Buyers can only pick times inside your hours, so check that those are right.</p>
          <Link href={withSeller("/account/seller/availability", sellerId)} className={sellerQuietBtn + " mt-4"}>See your hours</Link>
        </div>
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Bookings">
          {data.bookings.map((b) => {
            const status = bookingStatusText(b);
            return (
              <li key={b.id} className={sellerCard} data-testid="seller-booking">
                <p className="flex flex-wrap items-center gap-2">
                  <StatusChip tone={status.tone}>{status.text}</StatusChip>
                  {b.simulated && <SimulatedBadge />}
                </p>
                <h2 className="mt-2 font-bold text-navy">{b.when}</h2>
                <p className="mt-1 text-ink">{b.title}{b.buyer && ", for " + b.buyer}</p>
                <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                  <address className="not-italic text-ink">{b.address.map((l) => <span key={l} className="block">{l}</span>)}</address>
                  <dl className="text-ink">
                    <div className="flex justify-between gap-4"><dt>Price</dt><dd className="tabular-nums">{fmtCents(b.priceCents)}</dd></div>
                    <div className="flex justify-between gap-4"><dt>{b.balanceCents === 0 ? "Paid in full" : "Deposit paid"}</dt><dd className="tabular-nums">{fmtCents(b.depositCents)}</dd></div>
                    {b.balanceCents > 0 && b.status === "CONFIRMED" && <div className="flex justify-between gap-4"><dt>Due after the work is done</dt><dd className="tabular-nums">{fmtCents(b.balanceCents)}</dd></div>}
                  </dl>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {data.pages > 1 && (
        <nav aria-label="Pages" className="mt-5 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(view, page - 1)} className="font-semibold text-navy underline underline-offset-2">Previous page</Link>}
          <span className="text-ink-soft">Page {page} of {data.pages}</span>
          {page < data.pages && <Link href={href(view, page + 1)} className="font-semibold text-navy underline underline-offset-2">Next page</Link>}
        </nav>
      )}
    </SellerShell>
  );
};

SellerBookingsPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// Works with the marketplace off, as long as this seller has had a booking. Everyone on the team can see it, as with orders.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  if ((await loadBookingsSummary(seller.id)).total === 0) {
    const gate = await marketGate(ctx);
    if (gate) return gate;
  }
  const view: BookingsView = ctx.query.view === "all" ? "all" : "upcoming";
  const page = typeof ctx.query.page === "string" && /^\d{1,4}$/.test(ctx.query.page) ? Math.max(Number(ctx.query.page), 1) : 1;
  const data = await loadSellerBookings(seller.id, view, page);
  return { props: { sellerId: seller.id, name: seller.displayName, isTest: seller.isTest, view, page, data } };
};

export default SellerBookingsPage;
