import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { sellerCard, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { isMarketEnabled } from "@/lib/market/flags";
import { buyerOrderPath, orderStatusText } from "@/lib/market/order-text";
import { loadBuyerOrders, type BuyerOrders } from "@/lib/market/order-views";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  /** Null when there's nothing to list yet. */
  list: BuyerOrders | null;
  page: number;
}

const MarketOrdersPage: NextPageWithLayout<Props> = ({ list, page }) => (
  <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
    <Head><title>Market orders | Fixer Nation</title></Head>
    <AccountNav />
    <h1 className="mt-6 font-display text-3xl font-normal text-navy">Market orders</h1>
    <p className="mt-2 text-sm text-ink-soft">Everything you&apos;ve bought on Fixer Market.</p>
    {!list ? (
      <div className={sellerCard + " mt-6 text-center"}>
        <p className="font-bold text-navy">You haven&apos;t ordered anything yet</p>
        <p className="mt-1 text-sm text-ink-soft">Your orders will show up here after you check out.</p>
        <Link href="/market" className={sellerPrimaryBtn + " mt-4"}>Browse Fixer Market</Link>
      </div>
    ) : (
      <>
        <ul className="mt-6 space-y-4" aria-label="Your orders">
          {list.orders.map((o) => {
            const status = orderStatusText(o.status, o.late, o.checking);
            const [first, ...others] = o.items;
            return (
              <li key={o.id} className={sellerCard} data-testid="market-order">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                      <StatusChip tone={status.tone}>{status.text}</StatusChip>
                      {o.simulated && <SimulatedBadge />}
                      <When value={o.createdAt} />
                    </p>
                    <h2 className="mt-2 font-bold text-navy">
                      <Link href={buyerOrderPath(o.id)} className="underline-offset-2 hover:underline">
                        {first ? first.quantity + " x " + first.title : "Order"}
                        {others.length > 0 && " and " + others.length + " more"}
                      </Link>
                    </h2>
                    <p className="mt-1 text-sm text-ink-soft">From {o.sellers.join(" and ")}</p>
                  </div>
                  <p className="font-display text-2xl tabular-nums text-navy">{fmtCents(o.totalCents)}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {list.pages > 1 && (
          <nav aria-label="Order pages" className="mt-6 flex items-center gap-3 text-sm text-ink-soft">
            {page > 1 && <Link href={"/account/market-orders?page=" + (page - 1)} className={sellerQuietBtn}>Newer</Link>}
            <span>Page {page} of {list.pages}</span>
            {page < list.pages && <Link href={"/account/market-orders?page=" + (page + 1)} className={sellerQuietBtn}>Older</Link>}
          </nav>
        )}
      </>
    )}
  </section>
);

MarketOrdersPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Works with the marketplace off for anyone who has an order. For everyone else the page doesn't exist then.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) {
    if (!(await isMarketEnabled())) return { notFound: true };
    return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  }
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(ctx.query.page)) || 1));
  const list = await loadBuyerOrders(session.user.id, page);
  if (!list && !(await isMarketEnabled())) return { notFound: true };
  if (list && page > list.pages) return { redirect: { destination: "/account/market-orders?page=" + list.pages, permanent: false } };
  return { props: { list, page } };
};

export default MarketOrdersPage;
