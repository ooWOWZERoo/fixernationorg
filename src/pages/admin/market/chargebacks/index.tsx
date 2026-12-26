import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { FraudWarnings } from "@/components/admin/market/FraudWarnings";
import { EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, apiRequest, fmtCents, fmtDate, fmtDateTime, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { adminChargebackPath, chargebackStatusText, reasonText } from "@/lib/market/chargeback-text";
import type { AdminChargebacks } from "@/lib/market/chargeback-views";
import type { SyncReport } from "@/lib/market/chargebacks";
import type { NextPageWithLayout } from "@/types/next";

const VIEWS = [{ key: "waiting", label: "Needs us" }, { key: "open", label: "All open" }, { key: "all", label: "All disputes" }] as const;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function syncText(r: SyncReport): { ok: boolean; text: string } {
  const own = r.own === 0 ? "" : r.own === 1 ? " We skipped 1 because you bought or sold the order. The daily check will read it." : " We skipped " + r.own + " because you bought or sold the orders. The daily check will read them.";
  const read = r.synced === 0 && r.own > 0 ? "Nothing else to update." : r.synced === 0 ? "Stripe has no marketplace disputes to update." : r.synced === 1 ? "1 dispute is up to date with Stripe." : r.synced + " disputes are up to date with Stripe.";
  if (r.failed > 0) return { ok: false, text: read + own + " " + r.failed + " couldn't be read. Try again in a few minutes." };
  return { ok: true, text: read + own + (r.more ? " There are more to go, so press it again." : "") };
}

const AdminChargebacksPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const view = VIEWS.find((v) => v.key === one(router.query.view))?.key ?? "waiting";
  const page = Math.max(1, Math.trunc(Number(one(router.query.page))) || 1);
  const unmatched = one(router.query.unmatched).slice(0, 80);
  const { state, reload } = useApi<AdminChargebacks>(router.isReady ? "/api/admin/market/chargebacks?" + new URLSearchParams({ view, page: String(page) }) : null);
  const data = state.status === "ready" ? state.data : null;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const go = (v: string, p = 1) => router.replace({ pathname: router.pathname, query: { ...(v === "waiting" ? {} : { view: v }), ...(p > 1 ? { page: String(p) } : {}) } }, undefined, { shallow: true, scroll: false });
  async function sync() {
    setBusy(true);
    setResult(null);
    const r = await apiRequest<SyncReport>("/api/admin/market/chargebacks/sync", { method: "POST", body: {} });
    setBusy(false);
    setResult(r.ok ? syncText(r.data) : { ok: false, text: r.error });
    reload();
  }

  return (
    <div>
      <Head><title>Bank disputes | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/chargebacks" title="Bank disputes" intro="Payments a buyer disputed with their bank. The payout for the order waits while the bank decides. If nobody answers before Stripe's deadline, the dispute is lost."
        actions={isSuper && <button type="button" className={quietBtn} onClick={sync} disabled={busy}>{busy ? "Asking Stripe..." : "Sync from Stripe"}</button>}
      />
      <div aria-live="polite">{result && <div className="mb-4"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      {unmatched && (
        <p role="note" data-testid="unmatched" className="mb-5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <span className="break-all font-mono">{unmatched}</span> is about a marketplace charge that has no order here, so it isn&apos;t in this list. Look it up in Stripe and deal with it there.
        </p>
      )}
      {data && data.warnings.length > 0 && <FraudWarnings warnings={data.warnings} isSuper={isSuper} reload={reload} />}
      <nav aria-label="Dispute views" className="mb-5 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {VIEWS.map((v) => (
          <button
            key={v.key} type="button" aria-current={view === v.key ? "page" : undefined} onClick={() => go(v.key)}
            className={`px-4 py-2.5 text-sm font-semibold ${view === v.key ? "border-b-2 border-navy text-navy dark:border-sky-400 dark:text-sky-300" : "text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {v.label}{v.key === "waiting" && data ? " (" + data.waitingCount + ")" : ""}
          </button>
        ))}
      </nav>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && data.chargebacks.length === 0 && (
        view === "waiting"
          ? <EmptyState title="No disputes need us right now.">They show up here when a bank wants an answer, or when we have to sort out who one is about.</EmptyState>
          : <EmptyState title={view === "open" ? "No open disputes." : "No disputes yet."}>Stripe tells us as soon as a buyer disputes a marketplace payment.</EmptyState>
      )}
      {(state.status === "loading" || (data && data.chargebacks.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[56rem] text-sm">
            <caption className="sr-only">Bank disputes, {view === "all" ? "newest first" : "the soonest deadline first"}</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Reason</th>
                <th scope="col" className={thCls}>Seller</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Answer due</th>
                <th scope="col" className={`${thCls} text-right`}>Amount</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={5} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.chargebacks.map((c) => {
                  const s = chargebackStatusText(c);
                  return (
                    <tr key={c.id}>
                      <td className={tdCls}>
                        <Link href={adminChargebackPath(c.id)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{reasonText(c.reason)}</Link>
                        <span className="block text-xs text-slate-500 dark:text-slate-400">Opened {fmtDate(c.createdAt)}</span>
                      </td>
                      <td className={tdCls}>{c.shops.join(", ")}</td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap items-center gap-1.5">
                          <StatusChip tone={s.tone}>{s.text}</StatusChip>
                          {c.attention && <StatusChip tone="action">Needs a look</StatusChip>}
                          {c.simulated && <SimulatedBadge />}
                        </span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{c.evidenceSubmittedAt ? "Answered" : c.evidenceDueAt ? fmtDateTime(c.evidenceDueAt) : "None"}</td>
                      <td className={`${tdCls} whitespace-nowrap text-right font-semibold tabular-nums`}>{fmtCents(c.amountCents)}</td>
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
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go(view, page - 1)}>Previous</button>
          <span>Page {page} of {data.pages}</span>
          <button type="button" className={quietBtn} disabled={page >= data.pages} onClick={() => go(view, page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
};

AdminChargebacksPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminChargebacksPage;
