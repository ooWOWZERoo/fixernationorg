import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { fmtCents, SimulatedBadge } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { sellerCard, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { bookingPath, bookingStatusText } from "@/lib/market/booking-text";
import { loadBuyerBookings, type BuyerBookings } from "@/lib/market/booking-views";
import { isMarketEnabled } from "@/lib/market/flags";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  /** Null when there's nothing to list yet. */
  list: BuyerBookings | null;
  page: number;
}

const BookingsPage: NextPageWithLayout<Props> = ({ list, page }) => (
  <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
    <Head><title>Bookings | Fixer Nation</title></Head>
    <AccountNav />
    <h1 className="mt-6 font-display text-3xl font-normal text-navy">Bookings</h1>
    <p className="mt-2 text-sm text-ink-soft">Services you&apos;ve booked on Fixer Market.</p>
    {!list ? (
      <div className={sellerCard + " mt-6 text-center"}>
        <p className="font-bold text-navy">You haven&apos;t booked anything yet</p>
        <p className="mt-1 text-sm text-ink-soft">Your bookings will show up here once you&apos;ve paid a deposit.</p>
        <Link href="/market" className={sellerPrimaryBtn + " mt-4"}>Browse Fixer Market</Link>
      </div>
    ) : (
      <>
        <ul className="mt-6 space-y-4" aria-label="Your bookings">
          {list.bookings.map((b) => {
            const status = bookingStatusText(b);
            return (
              <li key={b.id} className={sellerCard} data-testid="market-booking">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <StatusChip tone={status.tone}>{status.text}</StatusChip>
                      {b.simulated && <SimulatedBadge />}
                    </p>
                    <h2 className="mt-2 font-bold text-navy"><Link href={bookingPath(b.id)} className="underline-offset-2 hover:underline">{b.title}</Link></h2>
                    <p className="mt-1 text-ink">{b.when}</p>
                    <p className="mt-1 text-sm text-ink-soft">With {b.seller}</p>
                  </div>
                  <p className="font-display text-2xl tabular-nums text-navy">{fmtCents(b.priceCents)}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {list.pages > 1 && (
          <nav aria-label="Booking pages" className="mt-6 flex items-center gap-3 text-sm text-ink-soft">
            {page > 1 && <Link href={"/account/bookings?page=" + (page - 1)} className={sellerQuietBtn}>Later</Link>}
            <span>Page {page} of {list.pages}</span>
            {page < list.pages && <Link href={"/account/bookings?page=" + (page + 1)} className={sellerQuietBtn}>Earlier</Link>}
          </nav>
        )}
      </>
    )}
  </section>
);

BookingsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Works with the marketplace off for anyone who has a booking. For everyone else the page doesn't exist then.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) {
    if (!(await isMarketEnabled())) return { notFound: true };
    return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  }
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(ctx.query.page)) || 1));
  const list = await loadBuyerBookings(session.user.id, page);
  if (!list && !(await isMarketEnabled())) return { notFound: true };
  if (list && page > list.pages) return { redirect: { destination: "/account/bookings?page=" + list.pages, permanent: false } };
  return { props: { list, page } };
};

export default BookingsPage;
