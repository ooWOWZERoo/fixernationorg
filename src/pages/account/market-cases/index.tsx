import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { sellerCard, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { pageParam } from "@/lib/market/case-api";
import { KIND_TEXT, buyerCasePath, caseStatusText } from "@/lib/market/case-text";
import { loadBuyerCases, type CaseList } from "@/lib/market/case-views";
import { marketGate } from "@/lib/market/gate";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  list: CaseList;
  page: number;
}

const MarketCasesPage: NextPageWithLayout<Props> = ({ list, page }) => (
  <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
    <Head><title>Returns and problems | Fixer Nation</title></Head>
    <AccountNav />
    <h1 className="mt-6 font-display text-3xl font-normal text-navy">Returns and problems</h1>
    <p className="mt-2 text-sm text-ink-soft">Anything you&apos;ve asked a Fixer Market seller to put right.</p>
    {list.total === 0 ? (
      <div className={sellerCard + " mt-6 text-center"} data-testid="no-cases">
        <p className="font-bold text-navy">You haven&apos;t opened any cases</p>
        <p className="mt-1 text-sm text-ink-soft">If something is wrong with an order, open it and choose &quot;Return or report a problem&quot;.</p>
        <Link href="/account/market-orders" className={sellerPrimaryBtn + " mt-4"}>See your orders</Link>
      </div>
    ) : (
      <>
        <ul className="mt-6 space-y-4" aria-label="Your cases">
          {list.cases.map((c) => {
            const status = caseStatusText("BUYER", c.status);
            return (
              <li key={c.id} className={sellerCard} data-testid="market-case">
                <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft"><StatusChip tone={status.tone}>{status.text}</StatusChip>{c.simulated && <SimulatedBadge />}<When value={c.createdAt} /></p>
                <h2 className="mt-2 font-bold text-navy"><Link href={buyerCasePath(c.id)} className="underline-offset-2 hover:underline">{c.quantity} x {c.title}</Link></h2>
                <p className="mt-1 text-sm text-ink-soft">{KIND_TEXT[c.kind].label}. Sold by {c.shop}.</p>
                {c.sellerDueAt && <p className="mt-1 text-sm text-ink-soft">The seller has until <When value={c.sellerDueAt} time /> to answer.</p>}
              </li>
            );
          })}
        </ul>
        {list.pages > 1 && (
          <nav aria-label="Case pages" className="mt-6 flex items-center gap-3 text-sm text-ink-soft">
            {page > 1 && <Link href={"/account/market-cases?page=" + (page - 1)} className={sellerQuietBtn}>Newer</Link>}
            <span>Page {page} of {list.pages}</span>
            {page < list.pages && <Link href={"/account/market-cases?page=" + (page + 1)} className={sellerQuietBtn}>Older</Link>}
          </nav>
        )}
      </>
    )}
  </section>
);

MarketCasesPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const page = pageParam(ctx.query.page);
  const list = await loadBuyerCases(session.user.id, page);
  if (page > list.pages) return { redirect: { destination: "/account/market-cases?page=" + list.pages, permanent: false } };
  return { props: { list, page } };
};

export default MarketCasesPage;
