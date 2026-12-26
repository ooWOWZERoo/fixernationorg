import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, TestBadge, apiRequest, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { AdminCardList, RunReport } from "@/lib/market/scorecard";
import type { MedianNumber, RateNumber } from "@/lib/market/scorecard-core";
import { NOT_ENOUGH, SCORECARDS_OFF, durationText, informLine, percentText } from "@/lib/market/scorecard-text";
import type { NextPageWithLayout } from "@/types/next";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function runText(r: RunReport): { ok: boolean; text: string } {
  if (r.off) return { ok: false, text: SCORECARDS_OFF };
  const done = r.computed === 1 ? "1 scorecard is up to date." : r.computed + " scorecards are up to date.";
  if (r.failed > 0) return { ok: false, text: done + " " + r.failed + " couldn't be worked out. Try again in a few minutes." };
  return { ok: true, text: done + (r.more ? " There are more sellers, so press it again." : "") };
}

const rate = (r: RateNumber | undefined) => (!r ? "" : r.bps === null ? "None" : percentText(r.bps) + " (" + r.numerator + "/" + r.denominator + ")");
const reply = (m: MedianNumber | undefined) => (!m ? "" : m.medianMinutes === null ? (m.opened === 0 ? "No cases" : "No replies yet") : durationText(m.medianMinutes));

const AdminScorecardsPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const router = useRouter();
  const page = Math.max(1, Math.trunc(Number(one(router.query.page))) || 1);
  const { state, reload } = useApi<AdminCardList>(router.isReady ? "/api/admin/market/scorecards?page=" + page : null);
  const data = state.status === "ready" ? state.data : null;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    setBusy(true);
    setResult(null);
    const r = await apiRequest<RunReport>("/api/admin/market/scorecards/run", { method: "POST", body: {} });
    setBusy(false);
    setResult(r.ok ? runText(r.data) : { ok: false, text: r.error });
    reload();
  }
  const go = (p: number) => router.replace({ pathname: router.pathname, query: p > 1 ? { page: String(p) } : {} }, undefined, { shallow: true, scroll: false });

  return (
    <div>
      <Head><title>Seller scorecards | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/scorecards" title="Seller scorecards"
        intro="How each seller's orders went over the last 90 days. Only admins and the seller can see these. Nothing changes by itself because of a score."
        actions={<span className="flex flex-wrap gap-2"><Link href="/admin/market/overdue" className={quietBtn}>Overdue orders</Link><button type="button" className={quietBtn} onClick={run} disabled={busy}>{busy ? "Working it out..." : "Run now"}</button></span>}
      />
      <div aria-live="polite">{result && <div className="mb-4"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && !data.policyOn && <p role="note" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">{SCORECARDS_OFF} <Link href="/admin/market/policy" className="font-semibold underline">Open the Policy page</Link></p>}
      {data && data.rows.length === 0 && <EmptyState title="No sellers yet.">Sellers show up here once they've started selling.</EmptyState>}
      {(state.status === "loading" || (data && data.rows.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[64rem] text-sm">
            <caption className="sr-only">Seller scorecards</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Seller</th>
                <th scope="col" className={thCls}>Orders</th>
                <th scope="col" className={thCls}>Order problems</th>
                <th scope="col" className={thCls}>Late shipments</th>
                <th scope="col" className={thCls}>Canceled</th>
                <th scope="col" className={thCls}>First reply</th>
                <th scope="col" className={thCls}>Last 12 months</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={7} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.rows.map((s) => {
                  const c = s.card;
                  const full = c?.enough ? c.metrics : null;
                  return (
                    <tr key={s.sellerId}>
                      <td className={tdCls}>
                        <Link href={"/admin/market/scorecards/" + encodeURIComponent(s.sellerId)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{s.name}</Link>
                        <span className="mt-1 flex flex-wrap gap-1.5">{s.isTest && <TestBadge />}{c?.simulatedOnly && <SimulatedBadge />}</span>
                      </td>
                      <td className={`${tdCls} tabular-nums`}>{c ? c.ordersCounted : s.state === "off" ? "Off" : "None yet"}</td>
                      {c && !c.enough ? <td colSpan={4} className={`${tdCls} text-slate-500 dark:text-slate-300`}>{NOT_ENOUGH}</td> : (
                        <>
                          <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{full ? rate(full.DEFECT_RATE as RateNumber) : ""}</td>
                          <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{full ? rate(full.LATE_SHIPMENT as RateNumber) : ""}</td>
                          <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{full ? rate(full.CANCELLATION as RateNumber) : ""}</td>
                          <td className={`${tdCls} whitespace-nowrap`}>{full ? reply(full.RESPONSE_TIME as MedianNumber) : ""}</td>
                        </>
                      )}
                      <td className={tdCls}>
                        <span className="block text-xs text-slate-600 dark:text-slate-300">{informLine(s.inform.count)}</span>
                        {(s.inform.level === "near" || s.inform.level === "reached") && <StatusChip tone="watch">Check INFORM</StatusChip>}
                      </td>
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
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go(page - 1)}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={quietBtn} disabled={page >= data.pages} onClick={() => go(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
};

AdminScorecardsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminScorecardsPage;
