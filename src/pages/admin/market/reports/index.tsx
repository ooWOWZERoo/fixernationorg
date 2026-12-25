import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, TestBadge, apiRequest, cardCls, fmtDate, fmtDateTime, inputCls, labelCls, quietBtn, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { IP_CLAIM_NOTE, REASON_LABEL, type ReportReason } from "@/lib/market/report-rules";
import type { NextPageWithLayout } from "@/types/next";

type Group = {
  listing: { id: string; title: string; slug: string; status: string; seller: { id: string; displayName: string; isTest: boolean } };
  openCount: number;
  urgent: boolean;
  raised: boolean;
  ownShop: boolean;
  reports: { id: string; reason: ReportReason; details: string; createdAt: string; reporter: { id: string; name: string | null; email: string } | null }[];
};
type Closed = { id: string; reason: ReportReason; status: "ACTIONED" | "DISMISSED"; resolution: string | null; resolvedAt: string | null; listing: { id: string; title: string } };
type ListResponse = { groups: Group[]; threshold: number | null; truncated: boolean; closed: Closed[] };

type Pending = { group: Group; action: "dismiss" | "unpublish"; reportId?: string } | null;

const LISTING_STATUS: Record<string, string> = { APPROVED: "Live", UNPUBLISHED: "Taken off", PENDING_REVIEW: "Waiting for review", REJECTED: "Sent back", DRAFT: "Draft" };

const AdminReportsPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const { state, reload } = useApi<ListResponse>("/api/admin/market/reports");
  const [pending, setPending] = useState<Pending>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function open(p: NonNullable<Pending>) {
    setPending(p);
    setText("");
    setError(null);
  }

  async function confirm() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const body = pending.action === "dismiss" ? { action: "dismiss", reportId: pending.reportId, resolution: text.trim() } : { action: "unpublish", reason: text.trim() };
    const res = await apiRequest<{ closed: number }>("/api/admin/market/reports/" + encodeURIComponent(pending.group.listing.id), { method: "POST", body });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setNotice(pending.action === "dismiss" ? "Closed " + res.data.closed + (res.data.closed === 1 ? " report." : " reports.") : "The listing is off the shop and its reports are closed. The seller has been told why.");
    setPending(null);
    reload();
  }

  const groups = state.status === "ready" ? state.data.groups : [];
  const hasIp = groups.some((g) => g.reports.some((r) => r.reason === "IP_CLAIM"));

  return (
    <div>
      <Head><title>Reports | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/reports"
        title="Listing reports"
        intro="What buyers have told us about listings, grouped by listing. Reports about safety and rights claims come first. Nothing is hidden for you, however many reports a listing gets. You decide."
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100" data-testid="report-notice">{notice}</p>}</div>

      <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="ip-note">
        {IP_CLAIM_NOTE}
      </p>
      {state.status === "ready" && (
        <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
          {state.data.threshold === null
            ? "The report count doesn't change the order yet. A Super Admin can set a threshold under Policy."
            : "A listing moves up the queue once it has " + state.data.threshold + " open reports."}
        </p>
      )}

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "loading" && <div aria-busy="true" className="h-40 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-700" />}
      {state.status === "ready" && state.data.truncated && <p role="status" className="mb-4 text-sm font-semibold text-amber-800 dark:text-amber-200">There are more open reports than we can show at once. Clear some and the rest will appear.</p>}

      {state.status === "ready" && groups.length === 0 && <EmptyState title="No open reports.">When someone reports a listing it shows up here.</EmptyState>}

      <ul className="space-y-4" data-testid="report-groups">
        {groups.map((g) => (
          <li key={g.listing.id} className={cardCls} data-testid="report-group">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold text-slate-900 dark:text-white">{g.listing.title}</h2>
              {g.urgent && <StatusChip tone="action">Look at first</StatusChip>}
              {g.raised && <StatusChip tone="watch">Many reports</StatusChip>}
              <StatusChip tone="neutral">{LISTING_STATUS[g.listing.status] ?? g.listing.status}</StatusChip>
            </div>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {g.openCount} open {g.openCount === 1 ? "report" : "reports"}. From{" "}
              <Link href={"/admin/market/sellers/" + g.listing.seller.id} className="font-semibold text-navy underline dark:text-sky-200">{g.listing.seller.displayName}</Link>
              {g.listing.seller.isTest && <> <TestBadge /></>}.{" "}
              <Link href={"/admin/market/moderation?status=" + (g.listing.status === "UNPUBLISHED" ? "UNPUBLISHED" : "APPROVED") + "&id=" + encodeURIComponent(g.listing.id)} className="font-semibold text-navy underline dark:text-sky-200">Open it in listing review</Link>
            </p>
            <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-700">
              {g.reports.map((r) => (
                <li key={r.id} className="py-3 text-sm" data-testid="report-row">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900 dark:text-slate-100">{REASON_LABEL[r.reason]}</p>
                    {!g.ownShop && <button type="button" className={quietBtn} onClick={() => open({ group: g, action: "dismiss", reportId: r.id })}>Dismiss this one</button>}
                  </div>
                  {r.details && <p className="mt-1 whitespace-pre-wrap break-words text-slate-700 dark:text-slate-200">{r.details}</p>}
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {fmtDateTime(r.createdAt)}.{" "}
                    {g.ownShop ? "The name is hidden because this is your shop." : <>Reported by {r.reporter ? (r.reporter.name ? r.reporter.name + ", " : "") + r.reporter.email : "someone whose account was removed"}. Only admins see this.</>}
                  </p>
                </li>
              ))}
            </ul>
            {g.ownShop ? (
              <p className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300" data-testid="report-own-shop">You own or work for this shop, so another admin has to handle these.</p>
            ) : (
            <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-slate-700">
              <button type="button" className={quietBtn} onClick={() => open({ group: g, action: "dismiss" })}>Dismiss all</button>
              <button type="button" data-testid="report-unpublish" className={quietBtn} disabled={g.listing.status === "DRAFT" || g.listing.status === "PENDING_REVIEW" || g.listing.status === "REJECTED"} onClick={() => open({ group: g, action: "unpublish" })}>Take it off the shop</button>
            </div>
            )}
          </li>
        ))}
      </ul>

      {hasIp && <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">{IP_CLAIM_NOTE}</p>}

      {state.status === "ready" && state.data.closed.length > 0 && (
        <section className="mt-10" aria-labelledby="closed-h">
          <h2 id="closed-h" className="font-display text-xl font-normal text-slate-900 dark:text-white">Recently closed</h2>
          <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
            <table className="w-full text-sm">
              <caption className="sr-only">The last reports that were closed</caption>
              <thead className="border-b border-slate-100 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                <tr><th scope="col" className="px-4 py-3">Listing</th><th scope="col" className="px-4 py-3">Reason</th><th scope="col" className="px-4 py-3">Result</th><th scope="col" className="px-4 py-3">Closed</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {state.data.closed.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 align-top">{c.listing.title}</td>
                    <td className="px-4 py-3 align-top">{REASON_LABEL[c.reason]}</td>
                    <td className="px-4 py-3 align-top">{c.status === "ACTIONED" ? "Taken off the shop" : "Dismissed"}{c.resolution && <span className="block text-xs text-slate-500 dark:text-slate-400">{c.resolution}</span>}</td>
                    <td className="px-4 py-3 align-top whitespace-nowrap">{fmtDate(c.resolvedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={pending !== null}
        title={pending?.action === "unpublish" ? "Take this listing off the shop?" : pending?.reportId ? "Dismiss this report?" : "Dismiss every open report?"}
        confirmLabel={pending?.action === "unpublish" ? "Take it off" : "Dismiss"}
        tone={pending?.action === "unpublish" ? "danger" : "primary"}
        busy={busy}
        error={error}
        confirmDisabled={text.trim().length < 3}
        onCancel={() => setPending(null)}
        onConfirm={() => void confirm()}
      >
        {pending?.action === "unpublish" ? (
          <p>&quot;{pending.group.listing.title}&quot; comes off the shop and the seller can't put it back. Its open reports are closed. The seller reads the reason below, so don't name the person who reported it.</p>
        ) : (
          <p>This closes the report as not needing action. It stays in the record, with your note.</p>
        )}
        <div>
          <label htmlFor="report-reason" className={labelCls}>{pending?.action === "unpublish" ? "Reason the seller will read" : "Your note"}</label>
          <textarea id="report-reason" rows={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} className={inputCls} />
        </div>
      </ConfirmDialog>
    </div>
  );
};

AdminReportsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminReportsPage;
