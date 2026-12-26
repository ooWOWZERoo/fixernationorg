import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { StatusChip } from "@/components/dashboard/parts";
import {
  EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, fmtCents, fmtDateTime, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { adminOrderPath, orderStatusText, paymentText } from "@/lib/market/order-text";
import type { AdminOrders } from "@/lib/market/order-views";
import type { NextPageWithLayout } from "@/types/next";

const VIEWS = [{ key: "all", label: "All orders" }, { key: "review", label: "Needs a look" }, { key: "overdue", label: "Bookings with no outcome" }] as const;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const AdminOrdersPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const view = VIEWS.find((v) => v.key === one(router.query.view))?.key ?? "all";
  const page = Math.max(1, Math.trunc(Number(one(router.query.page))) || 1);
  const { state, reload } = useApi<AdminOrders>(router.isReady ? "/api/admin/market/orders?view=" + view + "&page=" + page : null);
  const data = state.status === "ready" ? state.data : null;

  function go(next: { view: string; page: number }) {
    router.replace({ pathname: router.pathname, query: { ...(next.view === "all" ? {} : { view: next.view }), ...(next.page > 1 ? { page: String(next.page) } : {}) } }, undefined, { shallow: true, scroll: false });
  }

  return (
    <div>
      <Head><title>Marketplace orders | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/orders" title="Orders" intro="Every Fixer Market order and what happened to its money. Turning the marketplace off stops new sales. Orders already placed keep going." />
      <nav aria-label="Order views" className="mb-5 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            aria-current={view === v.key ? "page" : undefined}
            onClick={() => go({ view: v.key, page: 1 })}
            className={`px-4 py-2.5 text-sm font-semibold ${view === v.key ? "border-b-2 border-navy text-navy dark:border-sky-400 dark:text-sky-300" : "text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {v.label}{data && v.key !== "all" ? " (" + (v.key === "review" ? data.reviewCount : data.overdueCount) + ")" : ""}
          </button>
        ))}
      </nav>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && data.orders.length === 0 && (
        view === "review"
          ? <EmptyState title="Nothing needs a look.">Late payments, disputes and refunds made in Stripe show up here.</EmptyState>
          : view === "overdue"
          ? <EmptyState title="No bookings to chase.">When a booking&apos;s day has passed and the seller hasn&apos;t marked it as done or missed, it shows up here.</EmptyState>
          : <EmptyState title={page > 1 ? "There's nothing on this page." : "No orders yet."}>Orders show up here as soon as someone starts to check out.</EmptyState>
      )}
      {view === "overdue" && data && data.orders.length > 0 && (
        <p className="mb-4 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          The sellers of these bookings haven&apos;t said how they went, so the buyer isn&apos;t asked for a balance and the seller isn&apos;t paid. Ask the seller to mark each one as done or missed.
        </p>
      )}
      {(state.status === "loading" || (data && data.orders.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[56rem] text-sm">
            <caption className="sr-only">Marketplace orders, newest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Placed</th>
                <th scope="col" className={thCls}>Buyer</th>
                <th scope="col" className={thCls}>Sellers</th>
                <th scope="col" className={thCls}>Order</th>
                <th scope="col" className={thCls}>Payment</th>
                <th scope="col" className={`${thCls} text-right`}>Total</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={6} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.orders.map((o) => {
                  const status = orderStatusText(o.status, o.late);
                  const pay = o.payment && paymentText(o.payment);
                  return (
                    <tr key={o.id}>
                      <td className={`${tdCls} whitespace-nowrap`}>
                        <Link href={adminOrderPath(o.id)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{fmtDateTime(o.createdAt)}</Link>
                        <span className="block font-mono text-xs text-slate-500 dark:text-slate-400">{o.id}</span>
                        {o.bookedFor && <span className="block text-xs text-slate-500 dark:text-slate-400">Booked for {o.bookedFor}</span>}
                      </td>
                      <td className={tdCls}>{o.buyer.name ?? o.buyer.email}</td>
                      <td className={tdCls}>{o.sellers.join(", ")}</td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusChip tone={status.tone}>{status.text}</StatusChip>
                          {o.holds > 0 && <StatusChip tone="action">On hold</StatusChip>}
                          {o.reviewReason && <StatusChip tone="action">Needs a look</StatusChip>}
                          {o.simulated && <SimulatedBadge />}
                        </span>
                      </td>
                      <td className={tdCls}>{pay && <StatusChip tone={pay.tone}>{pay.text}</StatusChip>}</td>
                      <td className={`${tdCls} whitespace-nowrap text-right font-semibold tabular-nums`}>{fmtCents(o.totalCents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            )}
          </table>
        </div>
      )}
      {data && data.total > data.pageSize && (
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ view, page: page - 1 })}>Previous</button>
          <span>Page {data.page} of {Math.ceil(data.total / data.pageSize)}</span>
          <button type="button" className={quietBtn} disabled={page * data.pageSize >= data.total} onClick={() => go({ view, page: page + 1 })}>Next</button>
        </div>
      )}
      <p className="mt-6 text-xs text-slate-500 dark:text-slate-400">
        To stop new sales, use the marketplace switch. Don&apos;t remove FNO_MARKET_PROD_UNLOCK for that: once there are live orders, it also stops their payments and refunds.
      </p>
    </div>
  );
};

AdminOrdersPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminOrdersPage;
