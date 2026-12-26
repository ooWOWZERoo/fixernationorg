import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip } from "@/components/dashboard/parts";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, apiRequest, cardCls, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, thCls, tdCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { CODE_LABEL, REVIEW_CODES, type ReviewCode, type StarRate } from "@/lib/market/review-core";
import type { QueueItem } from "@/lib/market/reviews";
import type { NextPageWithLayout } from "@/types/next";

type ListResponse = { items: QueueItem[]; rates: StarRate[]; policy: { premoderate: boolean; sellerReply: boolean } | null };
type Pending = { item: QueueItem; action: "reject" | "remove" | "dismiss" } | null;

const KIND_LABEL = { review: "Review", reply: "Shop reply", report: "Reported by a shop" } as const;

const AdminReviewsPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const { state, reload } = useApi<ListResponse>("/api/admin/market/reviews");
  const [pending, setPending] = useState<Pending>(null);
  const [code, setCode] = useState<ReviewCode | "">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function decide(item: QueueItem, action: "approve" | "reject" | "remove" | "dismiss", withCode: ReviewCode | null, withNote: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await apiRequest<{ status: string }>("/api/admin/market/reviews/" + encodeURIComponent(item.id) + "/moderate", { method: "POST", body: { target: item.kind, action, ...(withCode ? { code: withCode } : {}), ...(withNote.trim() ? { note: withNote.trim() } : {}), ...(item.kind === "review" && (action === "approve" || action === "reject") && item.version ? { version: item.version } : {}) } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      if (res.code === "review_changed") {
        setPending(null);
        reload();
      }
      return false;
    }
    setNotice(action === "approve" ? "Published." : action === "dismiss" ? "Report closed." : action === "reject" ? "Turned down. The writer has been told why." : "Taken down. The writer has been told why.");
    reload();
    return true;
  }

  async function confirm() {
    if (!pending) return;
    if (await decide(pending.item, pending.action, pending.action === "dismiss" ? null : (code as ReviewCode), note)) setPending(null);
  }

  function ask(item: QueueItem, action: "reject" | "remove" | "dismiss") {
    setPending({ item, action });
    setCode("");
    setNote("");
    setError(null);
  }

  const items = state.status === "ready" ? state.data.items : [];
  const rates = state.status === "ready" ? state.data.rates : [];
  const needsCode = pending !== null && pending.action !== "dismiss";

  return (
    <div>
      <Head><title>Reviews | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/reviews"
        title="Reviews"
        intro="Reviews, shop replies and shop reports waiting for a check, oldest first. Stars aren't shown here on purpose. You can turn something down only for one of six reasons, and a review being critical is never one of them."
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100" data-testid="review-notice">{notice}</p>}</div>
      <div aria-live="assertive">{error && pending === null && <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-2 text-sm font-semibold text-red-900 dark:bg-red-950 dark:text-red-100" data-testid="review-error">{error}</p>}</div>

      {state.status === "ready" && state.data.policy === null && (
        <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="reviews-off">
          Reviews are off. Buyers can&apos;t write them and nobody is asked, until a Super Admin sets the review values under <Link href="/admin/market/policy" className="font-semibold underline">Policy</Link>. What is already here can still be checked.
        </p>
      )}

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "loading" && <div aria-busy="true" className="h-40 rounded-xl bg-slate-200 motion-safe:animate-pulse dark:bg-slate-700" />}
      {state.status === "ready" && items.length === 0 && <EmptyState title="Nothing waiting.">New reviews, replies and reports show up here when they need a check.</EmptyState>}

      <ul className="space-y-4" data-testid="review-queue">
        {items.map((i) => (
          <li key={i.kind + i.id} className={cardCls} data-testid="review-item">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone={i.kind === "report" ? "action" : "watch"}>{KIND_LABEL[i.kind]}</StatusChip>
              {i.edited && <StatusChip tone="neutral">Edited</StatusChip>}
              {i.simulated && <SimulatedBadge />}
              <span className="text-xs text-slate-500 dark:text-slate-400">{fmtDateTime(i.createdAt)}</span>
            </div>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              {i.kind === "reply" ? "By " : "Written by "}{i.author}, about {i.listing}, from <Link href={"/admin/market/sellers/" + i.seller.id} className="font-semibold text-navy underline dark:text-sky-200">{i.seller.displayName}</Link>.
            </p>
            {i.title && <p className="mt-2 font-bold text-slate-900 dark:text-white">{i.title}</p>}
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-800 dark:text-slate-100" data-testid="review-text">{i.body}</p>
            {i.kind === "report" && (
              <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                The shop says: {i.reportReason}.{i.reportNote && <> {i.reportNote}</>}
              </p>
            )}
            {i.blocked ? (
              <p className="mt-3 border-t border-slate-100 pt-3 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300" data-testid="review-own-shop">This is about your own shop or a review you wrote, so another admin has to decide.</p>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-slate-700">
                {i.kind === "report" ? (
                  <>
                    <button type="button" className={quietBtn} onClick={() => ask(i, "dismiss")}>Leave the review up</button>
                    <button type="button" className={quietBtn} onClick={() => ask(i, "remove")}>Take the review down</button>
                  </>
                ) : (
                  <>
                    <button type="button" className={primaryBtn} disabled={busy} onClick={() => void decide(i, "approve", null, "")}>Publish</button>
                    <button type="button" className={quietBtn} onClick={() => ask(i, "reject")}>Turn it down</button>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      {state.status === "ready" && (
        <section className="mt-10" aria-labelledby="rates-h">
          <h2 id="rates-h" className="font-display text-xl font-normal text-slate-900 dark:text-white">How often each rating is turned down</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">Counts reviews our team has decided on: published, turned down or taken down. If low ratings are turned down much more often than high ones, the checks are leaning on sentiment and need another look.</p>
          <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
            <table className="w-full text-sm" data-testid="rejection-rates">
              <caption className="sr-only">Reviews turned down, by star rating</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr><th scope="col" className={thCls}>Rating</th><th scope="col" className={thCls}>Decided</th><th scope="col" className={thCls}>Turned down</th><th scope="col" className={thCls}>Rate</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {rates.map((r) => (
                  <tr key={r.rating} data-testid={"rate-" + r.rating}>
                    <th scope="row" className={tdCls + " text-left font-semibold"}>{r.rating} {r.rating === 1 ? "star" : "stars"}</th>
                    <td className={tdCls}>{r.decided}</td>
                    <td className={tdCls}>{r.rejected}</td>
                    <td className={tdCls}>{r.percent === null ? "No reviews decided yet" : r.percent.toFixed(1) + "%"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={pending !== null}
        title={pending?.action === "dismiss" ? "Leave this review up?" : pending?.action === "remove" ? "Take this review down?" : "Turn this down?"}
        confirmLabel={pending?.action === "dismiss" ? "Close the report" : pending?.action === "remove" ? "Take it down" : "Turn it down"}
        tone={pending?.action === "dismiss" ? "primary" : "danger"}
        busy={busy}
        error={error}
        confirmDisabled={needsCode ? code === "" : note.trim().length < 3}
        onCancel={() => {
          setPending(null);
          setError(null);
        }}
        onConfirm={() => void confirm()}
      >
        {needsCode ? (
          <>
            <p>The writer is told the reason you pick. It can only be one of these six. Nothing about what they thought of the item is a reason.</p>
            <div>
              <label htmlFor="review-code" className={labelCls}>Reason</label>
              <select id="review-code" value={code} onChange={(e) => setCode(e.target.value as ReviewCode)} className={inputCls}>
                <option value="">Choose one</option>
                {REVIEW_CODES.map((c) => <option key={c} value={c}>{CODE_LABEL[c]}</option>)}
              </select>
            </div>
          </>
        ) : (
          <p>The report is closed and the review stays where it is. The shop is told.</p>
        )}
        <div>
          <label htmlFor="review-note" className={labelCls}>{needsCode ? "Note for the record (optional)" : "Why you're closing it"}</label>
          <textarea id="review-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </div>
      </ConfirmDialog>
    </div>
  );
};

AdminReviewsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminReviewsPage;
