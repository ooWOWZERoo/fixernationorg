import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { StatusChip } from "@/components/dashboard/parts";
import { EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, TestBadge, fmtDate, fmtDateTime, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { OverdueQueue } from "@/lib/market/scorecard-sweep";
import { OVERDUE_EMPTY, OVERDUE_INTRO } from "@/lib/market/scorecard-text";
import type { NextPageWithLayout } from "@/types/next";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const AdminOverduePage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const page = Math.max(1, Math.trunc(Number(one(router.query.page))) || 1);
  const { state, reload } = useApi<OverdueQueue>(router.isReady ? "/api/admin/market/overdue?page=" + page : null);
  const data = state.status === "ready" ? state.data : null;
  const go = (p: number) => router.replace({ pathname: router.pathname, query: p > 1 ? { page: String(p) } : {} }, undefined, { shallow: true, scroll: false });

  return (
    <div>
      <Head><title>Overdue orders | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/overdue" title="Overdue orders" intro={OVERDUE_INTRO} actions={<Link href="/admin/market/scorecards" className={quietBtn}>Scorecards</Link>} />
      {data && (
        <p role="note" data-testid="auto-cancel-state" className="mb-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
          {data.autoCancel.on && !market.on
            ? "Canceling is set up, but the marketplace is off. No seller is warned and nothing is canceled until it's back on."
            : data.autoCancel.on
            ? "Canceling is on. Sellers are warned first, and an order is canceled only if it still has no tracking number " + data.autoCancel.graceHours + " hours later. The buyer gets everything back."
            : "Canceling is off. Nothing here is canceled by itself. A Super Admin can turn it on from the Policy page."}
        </p>
      )}
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && data.rows.length === 0 && <EmptyState title={OVERDUE_EMPTY}>Orders appear here when the handling time has passed and nothing has shipped.</EmptyState>}
      {(state.status === "loading" || (data && data.rows.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[60rem] text-sm">
            <caption className="sr-only">Overdue orders, the oldest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Order</th>
                <th scope="col" className={thCls}>Seller</th>
                <th scope="col" className={thCls}>Paid</th>
                <th scope="col" className={thCls}>Handling time ended</th>
                <th scope="col" className={thCls}>Same order, other sellers</th>
                <th scope="col" className={thCls}>Warning</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={6} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.rows.map((r) => (
                  <tr key={r.subOrderId}>
                    <td className={tdCls}>
                      <Link href={"/admin/market/orders/" + encodeURIComponent(r.orderId)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{r.items}</Link>
                      <span className="mt-1 flex flex-wrap gap-1.5">{r.simulated && <SimulatedBadge />}<StatusChip tone="watch">{r.daysLate === 0 ? "Due today" : r.daysLate + (r.daysLate === 1 ? " day late" : " days late")}</StatusChip></span>
                    </td>
                    <td className={tdCls}>
                      <Link href={"/admin/market/scorecards/" + encodeURIComponent(r.sellerId)} className="underline-offset-2 hover:underline">{r.shop}</Link>
                      {r.isTest && <span className="ml-2"><TestBadge /></span>}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(r.paidAt)}<span className="block text-xs text-slate-500 dark:text-slate-400">{r.handlingDays} {r.handlingDays === 1 ? "day" : "days"} to ship</span></td>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(r.dueAt)}</td>
                    <td className={tdCls}>{r.otherParts.total === 0 ? "Only this seller" : r.otherParts.shipped + " of " + r.otherParts.total + " shipped"}</td>
                    <td className={tdCls}>
                      {r.warnedAt ? <>Warned {fmtDate(r.warnedAt)}{r.cancelAfter && data.autoCancel.on && market.on && <span className="block text-xs text-slate-500 dark:text-slate-400">Can be canceled after {fmtDateTime(r.cancelAfter)}</span>}</> : "Not warned"}
                      {r.blocked && <span className="block text-xs text-slate-500 dark:text-slate-400">Left for you: {r.blocked}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={quietBtn} disabled={page >= data.pages} onClick={() => go(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
};

AdminOverduePage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminOverduePage;
