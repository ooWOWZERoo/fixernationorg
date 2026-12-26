import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { StatusChip } from "@/components/dashboard/parts";
import { ErrorState, MarketFlagBanner, MarketHeader, TestBadge, cardCls, quietBtn, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { ScorecardView } from "@/components/market/ScorecardView";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { AdminCard } from "@/lib/market/scorecard";
import { NO_AUTO_CHANGE, informLine, informWarning } from "@/lib/market/scorecard-text";
import type { NextPageWithLayout } from "@/types/next";

interface Props extends MarketAdminBase {
  sellerId: string;
}

const AdminScorecardPage: NextPageWithLayout<Props> = ({ market, sellerId }) => {
  const { state, reload } = useApi<AdminCard>("/api/admin/market/scorecards?sellerId=" + encodeURIComponent(sellerId));
  const data = state.status === "ready" ? state.data : null;
  const sellerHref = "/admin/market/sellers/" + encodeURIComponent(sellerId);
  const warning = data ? informWarning(data.inform.level) : null;
  return (
    <div>
      <Head><title>{data ? data.name + " scorecard" : "Scorecard"} | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/scorecards" title={data ? data.name : "Seller scorecard"}
        intro="The last 90 days of this seller's orders. Every number shows what it was counted out of and links to the records behind it."
        actions={<Link href="/admin/market/scorecards" className={quietBtn}>All scorecards</Link>}
      />
      {state.status === "error" && <ErrorState message={state.httpStatus === 404 ? "That seller doesn't exist." : state.error} onRetry={reload} />}
      {data && (
        <div className="space-y-5">
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            {data.isTest && <TestBadge />}<span>{data.tier} tier</span><span>{data.status.toLowerCase()}</span>
            {data.computedAt && <span>Worked out {new Date(data.computedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span>}
          </p>
          <ScorecardView data={data} audience="admin" />
          <section className={cardCls} aria-label="Sales in the last 12 months" data-testid="inform">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-100">Sales in the last 12 months</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{informLine(data.inform.count)}</p>
            {data.inform.level === "off" && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">The warning is off until both INFORM numbers are set on the <Link href="/admin/market/policy" className="underline">Policy page</Link>.</p>}
            {warning && <p className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-100"><StatusChip tone="watch">Check INFORM</StatusChip>{warning}</p>}
          </section>
          <section className={cardCls} aria-label="What you can change">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-100">What you can do about it</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{NO_AUTO_CHANGE}</p>
            <ul className="mt-3 flex flex-wrap gap-2">
              <li><Link href={sellerHref} className={quietBtn}>Seller status and tier</Link></li>
              <li><Link href="/admin/market/payouts" className={quietBtn}>Payout holds and reserves</Link></li>
              <li><Link href="/admin/market/moderation" className={quietBtn}>Listing review</Link></li>
              <li><Link href="/admin/market/overdue" className={quietBtn}>Overdue orders</Link></li>
            </ul>
          </section>
        </div>
      )}
    </div>
  );
};

AdminScorecardPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  const sellerId = ctx.params?.sellerId;
  if (typeof sellerId !== "string") return { notFound: true };
  return { props: { ...r.base, sellerId } };
};

export default AdminScorecardPage;
