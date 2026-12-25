import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { StatusChip } from "@/components/dashboard/parts";
import { EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, fmtCents, fmtDate, fmtDateTime, inputCls, labelCls, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { AdminCases } from "@/lib/market/case-admin-views";
import type { CaseStatus } from "@/lib/market/case-core";
import type { DecisionState } from "@/lib/market/case-decision-core";
import { KIND_TEXT, adminCasePath, caseStatusText } from "@/lib/market/case-text";
import type { NextPageWithLayout } from "@/types/next";

const VIEWS = [{ key: "waiting", label: "Needs us" }, { key: "open", label: "All open" }, { key: "all", label: "All cases" }] as const;
const STATUSES: CaseStatus[] = ["OPEN", "SELLER_RESPONDED", "AWAITING_RETURN", "RETURN_IN_TRANSIT", "RETURN_RECEIVED", "ESCALATED", "RESOLVED", "WITHDRAWN"];
const DECISION: Partial<Record<DecisionState, string>> = { waiting: "Waiting for approval", running: "Being carried out", failed: "Refund failed" };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const AdminCasesPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const view = VIEWS.find((v) => v.key === one(router.query.view))?.key ?? "waiting";
  const status = one(router.query.status);
  const deadline = one(router.query.deadline);
  const page = Math.max(1, Math.trunc(Number(one(router.query.page))) || 1);
  const { state, reload } = useApi<AdminCases>(router.isReady ? "/api/admin/market/cases?" + new URLSearchParams({ view, status, deadline, page: String(page) }) : null);
  const data = state.status === "ready" ? state.data : null;

  function go(next: Partial<{ view: string; status: string; deadline: string; page: number }>) {
    const q = { view, status, deadline, page: 1, ...next };
    router.replace({ pathname: router.pathname, query: { ...(q.view === "waiting" ? {} : { view: q.view }), ...(q.status ? { status: q.status } : {}), ...(q.deadline ? { deadline: q.deadline } : {}), ...(q.page > 1 ? { page: String(q.page) } : {}) } }, undefined, { shallow: true, scroll: false });
  }

  return (
    <div>
      <Head><title>Buyer cases | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/cases" title="Buyer cases" intro="Returns, and orders that went wrong. The payout for that part of the order waits until a case is decided. Any admin can recommend a decision, and a Super Admin approves it." />
      <nav aria-label="Case views" className="mb-4 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {VIEWS.map((v) => (
          <button
            key={v.key} type="button" aria-current={view === v.key ? "page" : undefined} onClick={() => go({ view: v.key, status: "", deadline: "" })}
            className={`px-4 py-2.5 text-sm font-semibold ${view === v.key ? "border-b-2 border-navy text-navy dark:border-sky-400 dark:text-sky-300" : "text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {v.label}{v.key === "waiting" && data ? " (" + data.waitingCount + ")" : ""}
          </button>
        ))}
      </nav>
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <label><span className={labelCls}>Status</span>
          <select className={`${inputCls} dark:bg-slate-900`} value={status} onChange={(e) => go({ status: e.target.value, deadline: "" })}>
            <option value="">Any</option>
            {STATUSES.map((s) => <option key={s} value={s}>{caseStatusText("ADMIN", s).text}</option>)}
          </select>
        </label>
        <label><span className={labelCls}>Seller&apos;s answer</span>
          <select className={`${inputCls} dark:bg-slate-900`} value={deadline} onChange={(e) => go({ deadline: e.target.value, status: "", ...(e.target.value === "soon" && view === "waiting" ? { view: "open" } : {}) })}>
            <option value="">Any time</option>
            <option value="overdue">Overdue</option>
            <option value="soon">Due in the next 24 hours</option>
          </select>
        </label>
        {(status || deadline) && <button type="button" className={quietBtn} onClick={() => go({ status: "", deadline: "" })}>Clear filters</button>}
      </div>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && data.cases.length === 0 && (
        status || deadline || page > 1
          ? <EmptyState title="No cases match this.">Try another filter, or look at all cases.</EmptyState>
          : view === "waiting"
            ? <EmptyState title="Nothing needs us right now.">Cases show up here when a buyer asks us to step in, a seller agrees to a refund, a return is back, or a seller&apos;s time to answer runs out.</EmptyState>
            : <EmptyState title="No cases yet.">Buyers open them from their order page.</EmptyState>
      )}
      {(state.status === "loading" || (data && data.cases.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[60rem] text-sm">
            <caption className="sr-only">Buyer cases, {view === "all" ? "newest first" : "the soonest deadline first"}</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Item</th>
                <th scope="col" className={thCls}>Problem</th>
                <th scope="col" className={thCls}>Buyer</th>
                <th scope="col" className={thCls}>Seller</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Seller&apos;s answer due</th>
                <th scope="col" className={`${thCls} text-right`}>Asked for</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={7} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.cases.map((c) => {
                  const s = caseStatusText("ADMIN", c.status);
                  const decision = c.decision && c.status !== "WITHDRAWN" ? DECISION[c.decision] : undefined;
                  return (
                    <tr key={c.id}>
                      <td className={tdCls}>
                        <Link href={adminCasePath(c.id)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{c.quantity} x {c.title}</Link>
                        <span className="block text-xs text-slate-500 dark:text-slate-400">Opened {fmtDate(c.createdAt)}</span>
                      </td>
                      <td className={tdCls}>{KIND_TEXT[c.kind].label}</td>
                      <td className={tdCls}>{c.buyer}</td>
                      <td className={tdCls}>{c.shop}</td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusChip tone={s.tone}>{s.text}</StatusChip>
                          {decision && <StatusChip tone={c.decision === "running" ? "watch" : "action"}>{decision}</StatusChip>}
                          {c.simulated && <SimulatedBadge />}
                        </span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{c.sellerDueAt ? <>{fmtDateTime(c.sellerDueAt)}{c.overdue && <span className="block text-xs font-semibold text-red-700 dark:text-red-300">Overdue</span>}</> : "None"}</td>
                      <td className={`${tdCls} whitespace-nowrap text-right font-semibold tabular-nums`}>{fmtCents(c.requestedCents)}</td>
                    </tr>
                  );
                })}
              </tbody>
            )}
          </table>
        </div>
      )}
      {data && data.pages > 1 && (
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ page: page - 1 })}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={quietBtn} disabled={page >= data.pages} onClick={() => go({ page: page + 1 })}>Next</button>
        </div>
      )}
    </div>
  );
};

AdminCasesPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminCasesPage;
