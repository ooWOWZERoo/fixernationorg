import Head from "next/head";
import Link from "next/link";
import { Fragment, useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { FilterStatCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, TestBadge, apiRequest, cardCls, dangerBtn, fmtDate, inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { KIND_LABEL, type CredentialKind } from "@/lib/market/credential-rules";
import type { AdminCredentialView } from "@/lib/market/credentials";
import type { NextPageWithLayout } from "@/types/next";

type Tab = "SUBMITTED" | "VERIFIED" | "CLOSED";
type Attention = { listingId: string; title: string; categoryName: string; sellerId: string; sellerName: string; missing: CredentialKind[] };
type ListResponse = {
  credentials: AdminCredentialView[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<string, number>;
  policy: { open: true; kinds: CredentialKind[]; expiryRule: string } | { open: false; message: string };
  attention: Attention[];
};

const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: "SUBMITTED", label: "Waiting for a check", hint: "Oldest first" },
  { id: "VERIFIED", label: "Checked", hint: "Soonest to expire first" },
  { id: "CLOSED", label: "Closed", hint: "Turned down, expired or taken off" },
];
const CHIP: Record<string, { tone: Tone; text: string }> = {
  SUBMITTED: { tone: "watch", text: "Waiting for a check" },
  VERIFIED: { tone: "ok", text: "Checked" },
  REJECTED: { tone: "action", text: "Turned down" },
  EXPIRED: { tone: "neutral", text: "Expired" },
  REVOKED: { tone: "action", text: "Taken off" },
};

const AdminCredentialsPage: NextPageWithLayout<MarketAdminBase> = ({ market }) => {
  const [tab, setTab] = useState<Tab>("SUBMITTED");
  const [page, setPage] = useState(1);
  const { state, reload } = useApi<ListResponse>("/api/admin/market/credentials?tab=" + tab + "&page=" + page);
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const counts = state.status === "ready" ? state.data.counts : {};
  const closedCount = (counts.REJECTED ?? 0) + (counts.EXPIRED ?? 0) + (counts.REVOKED ?? 0);
  const countOf = (t: Tab) => (t === "CLOSED" ? closedCount : counts[t] ?? 0);

  async function runNow() {
    setRunning(true);
    setRunError(null);
    const res = await apiRequest<{ expired: number; warned30: number; warned7: number; needAttention: number }>("/api/admin/market/credentials/sweep", { method: "POST", body: {} });
    setRunning(false);
    if (!res.ok) return setRunError(res.error);
    setNotice("Done. " + res.data.expired + " expired, " + res.data.warned30 + " reminded at 30 days, " + res.data.warned7 + " reminded at 7 days.");
    reload();
  }

  return (
    <div>
      <Head><title>Credentials | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/credentials"
        title="Seller credentials"
        intro="Licenses and insurance that sellers have sent in. A badge only shows after you've looked the record up at the issuer's own register or certificate and written down what you found. We keep the last four characters of a number, never the whole thing."
        actions={<button type="button" className={quietBtn} disabled={running} onClick={() => void runNow()}>{running ? "Running..." : "Run the daily check now"}</button>}
      />

      <div aria-live="polite">{notice && <p className="mb-4 rounded-lg bg-green-50 px-4 py-2 text-sm font-semibold text-green-900 dark:bg-green-950 dark:text-green-100" data-testid="credential-notice">{notice}</p>}</div>
      {runError && <p role="alert" className="mb-4 text-sm font-semibold text-red-700 dark:text-red-300">{runError}</p>}

      {state.status === "ready" && !state.data.policy.open && (
        <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="credentials-closed">
          {state.data.policy.message} <Link href="/admin/market/policy" className="underline">Policy</Link>
        </p>
      )}

      {state.status === "ready" && state.data.attention.length > 0 && (
        <section className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" aria-labelledby="attention-h" data-testid="credential-attention">
          <h2 id="attention-h" className="font-bold">Live listings that need a credential they don't have</h2>
          <p className="mt-1">These stay on the shop. We don't hide listings or cancel anything on our own. Look at each one and decide.</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {state.data.attention.map((a) => (
              <li key={a.listingId}>
                {a.title} in {a.categoryName}, from <Link href={"/admin/market/sellers/" + a.sellerId} className="font-semibold underline">{a.sellerName}</Link>, is missing {a.missing.map((k) => KIND_LABEL[k].toLowerCase()).join(" and ")}.
              </li>
            ))}
          </ul>
        </section>
      )}

      <div role="group" aria-label="Show credentials that are" className="mb-5 grid gap-3 sm:grid-cols-3">
        {TABS.map((t) => (
          <FilterStatCard key={t.id} label={t.label} value={countOf(t.id)} hint={t.hint} active={tab === t.id} onClick={() => { setTab(t.id); setPage(1); setOpen(null); }} />
        ))}
      </div>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "ready" && state.data.credentials.length === 0 && (
        <EmptyState title={tab === "SUBMITTED" ? "You're all caught up." : "Nothing here yet."}>{tab === "SUBMITTED" ? "Nothing is waiting for a check." : "Records land here as they reach this stage."}</EmptyState>
      )}

      {(state.status === "loading" || (state.status === "ready" && state.data.credentials.length > 0)) && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Seller credentials, {TABS.find((t) => t.id === tab)?.label.toLowerCase()}</caption>
              <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Seller</th>
                  <th scope="col" className={thCls}>Kind</th>
                  <th scope="col" className={thCls}>Issuer</th>
                  <th scope="col" className={thCls}>State</th>
                  <th scope="col" className={thCls}>Ends</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              {state.status === "loading" ? (
                <SkeletonRows rows={4} cols={7} />
              ) : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {state.data.credentials.map((c) => (
                    <Fragment key={c.id}>
                      <tr data-testid="credential-row">
                        <th scope="row" className={`${tdCls} text-left font-normal`}>
                          <Link href={"/admin/market/sellers/" + c.seller.id} className="font-bold text-navy underline-offset-2 hover:underline dark:text-sky-200">{c.seller.displayName}</Link>
                          {c.seller.isTest && <> <TestBadge /></>}
                        </th>
                        <td className={tdCls}>{KIND_LABEL[c.kind]}</td>
                        <td className={tdCls}>{c.issuer}{c.referenceLast4 && <span className="block text-xs text-slate-500 dark:text-slate-400">Ends in {c.referenceLast4}</span>}</td>
                        <td className={tdCls}>{c.jurisdiction ?? ""}</td>
                        <td className={`${tdCls} whitespace-nowrap`}>{c.expiresOn ? fmtDate(c.expiresOn + "T00:00:00Z") : ""}{c.daysLeft !== null && c.daysLeft <= 30 && <span className="block text-xs text-amber-700 dark:text-amber-300">{c.daysLeft < 0 ? "Past its day" : c.daysLeft + (c.daysLeft === 1 ? " day left" : " days left")}</span>}</td>
                        <td className={tdCls}><StatusChip tone={CHIP[c.status].tone}>{CHIP[c.status].text}</StatusChip></td>
                        <td className={tdCls}>
                          {(c.status === "SUBMITTED" || c.status === "VERIFIED") && (
                            <button type="button" className={quietBtn} aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Close" : c.status === "SUBMITTED" ? "Check it" : "Details"}</button>
                          )}
                        </td>
                      </tr>
                      {open === c.id && (
                        <tr>
                          <td colSpan={7} className="bg-slate-50 px-4 py-4 dark:bg-slate-900">
                            <DecisionPanel c={c} onDone={(text) => { setNotice(text); setOpen(null); reload(); }} />
                          </td>
                        </tr>
                      )}
                      {open !== c.id && (c.status === "REJECTED" || c.status === "REVOKED") && c.decisionNote && (
                        <tr><td colSpan={7} className="px-4 pb-3 text-xs text-slate-500 dark:text-slate-400">{c.decisionNote}</td></tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              )}
            </table>
          </div>
          {state.status === "ready" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <span>{state.data.total} {state.data.total === 1 ? "record" : "records"}</span>
              <span className="flex items-center gap-2">
                <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span>Page {state.data.page} of {Math.max(1, Math.ceil(state.data.total / state.data.pageSize))}</span>
                <button type="button" className={quietBtn} disabled={page * state.data.pageSize >= state.data.total} onClick={() => setPage(page + 1)}>Next</button>
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function DecisionPanel({ c, onDone }: { c: AdminCredentialView; onDone: (notice: string) => void }) {
  const [source, setSource] = useState("");
  const [seen, setSeen] = useState("");
  const [expiresOn, setExpiresOn] = useState(c.expiresOn ?? "");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/admin/market/credentials/" + encodeURIComponent(c.id) + "/verify", { method: "POST", body });
    setBusy(false);
    if (res.ok) onDone(done);
    else setError(res.error);
  }

  if (c.status === "VERIFIED") {
    return (
      <div className={cardCls + " space-y-3"}>
        <p className="text-sm"><span className="font-bold">Where it was checked:</span> {c.checkedSource}</p>
        <p className="whitespace-pre-wrap break-words text-sm"><span className="font-bold">What was found:</span> {c.checkedNote}</p>
        <div>
          <label htmlFor={"revoke-" + c.id} className={labelCls}>Take the badge off, with a reason the seller will read</label>
          <textarea id={"revoke-" + c.id} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
        </div>
        {error && <p role="alert" className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
        <button type="button" className={dangerBtn} disabled={busy || note.trim().length < 3} onClick={() => void send({ action: "revoke", note: note.trim() }, "The badge is off.")}>Take the badge off</button>
      </div>
    );
  }

  return (
    <div className={cardCls + " mx-auto max-w-3xl space-y-4"} data-testid="credential-panel">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        Look this up at the issuer's own register or certificate, then write down where you looked and what you saw. A record can't be checked without both.
      </p>
      <div>
        <label htmlFor={"src-" + c.id} className={labelCls}>Where you checked</label>
        <input id={"src-" + c.id} value={source} maxLength={500} onChange={(e) => setSource(e.target.value)} placeholder="The state board's license lookup page" className={inputCls} />
      </div>
      <div>
        <label htmlFor={"seen-" + c.id} className={labelCls}>What you found</label>
        <textarea id={"seen-" + c.id} rows={3} maxLength={1000} value={seen} onChange={(e) => setSeen(e.target.value)} className={inputCls} />
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Don't paste the full license or policy number.</p>
      </div>
      <div>
        <label htmlFor={"exp-" + c.id} className={labelCls}>Good through</label>
        <input id={"exp-" + c.id} type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} className={inputCls + " max-w-xs"} />
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">The badge shows through the end of this day in the seller's time zone.</p>
      </div>
      <div>
        <label htmlFor={"note-" + c.id} className={labelCls}>Or, if you can't verify it, why (the seller reads this)</label>
        <textarea id={"note-" + c.id} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} />
      </div>
      {error && <p role="alert" className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button" data-testid="credential-verify" className={primaryBtn}
          disabled={busy || source.trim().length < 3 || seen.trim().length < 3 || expiresOn === ""}
          onClick={() => void send({ action: "verify", checkedSource: source.trim(), checkedNote: seen.trim(), expiresOn }, "Checked. The badge is live.")}
        >
          Mark as checked
        </button>
        <button type="button" className={quietBtn} disabled={busy || note.trim().length < 3} onClick={() => void send({ action: "reject", note: note.trim() }, "Turned down. The seller has been told.")}>Turn it down</button>
      </div>
    </div>
  );
}

AdminCredentialsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminCredentialsPage;
