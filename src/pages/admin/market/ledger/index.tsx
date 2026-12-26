import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SellerPicker, SimulatedBadge, SkeletonRows, SuperAdminNote, TestBadge, apiRequest, cardCls,
  fmtCents, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { AccrualBlockReason } from "@/lib/market/commission";
import type { CommissionGroup, CommissionPayable } from "@/lib/market/commission-views";
import type { LedgerReconciliation, ReconcileSection } from "@/lib/market/reconcile";
import type { ReconcileStatus } from "@/lib/market/reconcile-core";
import { ACCOUNT_TEXT, adminOrderPath } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

/** One saved try at comparing the ledger with Stripe. */
interface RunRow {
  id: string;
  day: string | null;
  from: string;
  to: string;
  automatic: boolean;
  failed: boolean;
  incomplete: boolean;
  stripeSimulated: boolean;
  matched: number;
  varianceCount: number;
  totalVarianceCents: number;
  unbalancedCount: number;
  unconfirmedCount: number;
  testProblemCount: number;
  ranByName?: string | null;
  ranAt: string;
}

interface Entry {
  id: string;
  journalId: string;
  account: string;
  amountCents: number;
  type: string;
  sellerId: string | null;
  orderId: string | null;
  lineId: string | null;
  stripeRef: string | null;
  simulated: boolean;
  memo: string | null;
  createdAt: string;
  seller: { displayName: string } | null;
}
interface ListResponse {
  entries: Entry[];
  total: number;
  simulatedCount: number;
  lastRun: RunRow | null;
  /** Days (UTC) nobody has fully checked yet. The last run can be fine while one of these isn't. */
  openDays: string[];
  page: number;
  pageSize: number;
}

const words = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ");
const accountName = (a: string) => ACCOUNT_TEXT[a] ?? words(a);

const TABS = [
  { key: "entries", label: "Entries" },
  { key: "reconcile", label: "Compare with Stripe" },
  { key: "commission", label: "Commission owed" },
  { key: "check", label: "Commission check" },
] as const;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const AdminLedgerPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const tab = TABS.find((t) => t.key === one(router.query.tab))?.key ?? "entries";

  function go(query: Record<string, string>) {
    const kept = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== ""));
    router.replace({ pathname: router.pathname, query: kept }, undefined, { shallow: true, scroll: false });
  }

  return (
    <div>
      <Head><title>Marketplace ledger | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/ledger"
        title="Ledger"
        intro="Every marketplace dollar, recorded as it moves. Entries can't be edited or deleted. A mistake is fixed by adding an entry that reverses it."
      />
      <nav aria-label="Ledger views" className="mb-5 flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            aria-current={tab === t.key ? "page" : undefined}
            onClick={() => go(t.key === "entries" ? {} : { tab: t.key })}
            className={`px-4 py-2.5 text-sm font-semibold ${tab === t.key ? "border-b-2 border-navy text-navy dark:border-sky-400 dark:text-sky-300" : "text-slate-500 hover:text-slate-800 dark:text-slate-300 dark:hover:text-white"}`}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {tab === "entries" && (
        <Entries
          ready={router.isReady}
          account={one(router.query.account)}
          journal={one(router.query.journal)}
          page={Math.max(1, Number(one(router.query.page)) || 1)}
          go={go}
        />
      )}
      {tab === "reconcile" && <Reconcile key={one(router.query.from) + one(router.query.to)} isSuper={isSuper} from={one(router.query.from)} to={one(router.query.to)} onJournal={(journal) => go({ journal })} />}
      {tab === "commission" && <CommissionOwed />}
      {tab === "check" && <CommissionCheck />}
    </div>
  );
};

function Entries({ ready, account, journal, page, go }: { ready: boolean; account: string; journal: string; page: number; go: (q: Record<string, string>) => void }) {
  const params = new URLSearchParams({ page: String(page), ...(account ? { account } : {}) });
  const { state, reload } = useApi<ListResponse>(ready ? "/api/admin/market/ledger?" + params : null);
  const data = state.status === "ready" ? state.data : null;

  return (
    <div>
      {journal && <JournalView key={journal} id={journal} onClose={() => go({ account, page: page > 1 ? String(page) : "" })} />}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="w-64">
          <label htmlFor="ledger-account" className={labelCls}>Account</label>
          <select id="ledger-account" value={account} onChange={(e) => go({ account: e.target.value })} className={inputCls}>
            <option value="">All accounts</option>
            {Object.entries(ACCOUNT_TEXT).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </div>
        {data && data.total > 0 && (
          <p className="text-sm text-slate-500 dark:text-slate-300" aria-live="polite">
            {data.total.toLocaleString("en-US")} {data.total === 1 ? "entry" : "entries"}
            {data.simulatedCount > 0 && `, ${data.simulatedCount.toLocaleString("en-US")} simulated`}
          </p>
        )}
      </div>

      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {data && data.entries.length === 0 && (
        account || page > 1
          ? <EmptyState title="No entries here." action={<button type="button" className={quietBtn} onClick={() => go({})}>Show all entries</button>}>Nothing has been recorded that matches.</EmptyState>
          : <EmptyState title="The ledger is empty.">Entries show up here once orders are paid.</EmptyState>
      )}
      {(state.status === "loading" || (data && data.entries.length > 0)) && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[52rem] text-sm">
            <caption className="sr-only">Ledger entries, newest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>When</th>
                <th scope="col" className={thCls}>Account</th>
                <th scope="col" className={thCls}>What for</th>
                <th scope="col" className={thCls}>Seller</th>
                <th scope="col" className={`${thCls} text-right`}>Amount</th>
                <th scope="col" className={thCls}>Journal</th>
              </tr>
            </thead>
            {!data ? <SkeletonRows rows={6} cols={6} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {data.entries.map((e) => (
                  <tr key={e.id}>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(e.createdAt)}</td>
                    <td className={tdCls}>{accountName(e.account)}</td>
                    <td className={tdCls}>{words(e.type)} {e.simulated && <SimulatedBadge />}</td>
                    <td className={tdCls}>
                      {e.sellerId ? <Link href={`/admin/market/sellers/${e.sellerId}`} className="underline-offset-2 hover:underline">{e.seller?.displayName ?? e.sellerId}</Link> : "None"}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap text-right font-semibold tabular-nums`}>{fmtCents(e.amountCents)}</td>
                    <td className={tdCls}>
                      <button type="button" onClick={() => go({ account, page: page > 1 ? String(page) : "", journal: e.journalId })} className="break-all text-left font-mono text-xs text-navy underline-offset-2 hover:underline dark:text-sky-200">
                        {e.journalId}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Positive amounts are debits and negative amounts are credits, so money we owe shows as a negative.</p>

      {data && data.total > data.pageSize && (
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => go({ account, page: String(page - 1) })}>Previous</button>
          <span>Page {data.page} of {Math.ceil(data.total / data.pageSize)}</span>
          <button type="button" className={quietBtn} disabled={page * data.pageSize >= data.total} onClick={() => go({ account, page: String(page + 1) })}>Next</button>
        </div>
      )}
    </div>
  );
}

function JournalView({ id, onClose }: { id: string; onClose: () => void }) {
  const { state, reload } = useApi<{ journalId: string; entries: Entry[]; sumCents: number }>("/api/admin/market/ledger?journalId=" + encodeURIComponent(id));
  return (
    <section aria-labelledby="journal-title" data-testid="journal-view" className={`${cardCls} mb-6`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="journal-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Journal</h2>
          <p className="break-all font-mono text-xs text-slate-500 dark:text-slate-300">{id}</p>
        </div>
        <button type="button" className={quietBtn} onClick={onClose}>Close</button>
      </div>
      {state.status === "loading" && <p className="mt-4 text-sm text-slate-500 dark:text-slate-300">Loading...</p>}
      {state.status === "error" && <div className="mt-4"><ErrorState message={state.error} onRetry={reload} /></div>}
      {state.status === "ready" && (
        <>
          <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            {state.data.sumCents === 0 ? <StatusChip tone="ok">Balanced</StatusChip> : <StatusChip tone="action">Off by {fmtCents(state.data.sumCents)}</StatusChip>}
            {state.data.entries[0].simulated && <SimulatedBadge />}
            <span>Posted {fmtDateTime(state.data.entries[0].createdAt)}</span>
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <caption className="sr-only">Entries in this journal</caption>
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Account</th>
                  <th scope="col" className={`${thCls} text-right`}>Debit</th>
                  <th scope="col" className={`${thCls} text-right`}>Credit</th>
                  <th scope="col" className={thCls}>Order</th>
                  <th scope="col" className={thCls}>Stripe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {state.data.entries.map((e) => (
                  <tr key={e.id}>
                    <td className={tdCls}>{accountName(e.account)}{e.memo && <span className="block text-xs text-slate-500 dark:text-slate-400">{e.memo}</span>}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{e.amountCents > 0 ? fmtCents(e.amountCents) : ""}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{e.amountCents < 0 ? fmtCents(-e.amountCents) : ""}</td>
                    <td className={`${tdCls} break-all font-mono text-xs`}>{e.orderId ?? "None"}</td>
                    <td className={`${tdCls} break-all font-mono text-xs`}>{e.stripeRef ?? "None"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

const VARIANCE_TEXT: Record<Exclude<ReconcileStatus, "matched">, { tone: Tone; text: string }> = {
  amount_differs: { tone: "action", text: "Amounts differ" },
  missing_in_stripe: { tone: "action", text: "Not in Stripe" },
  missing_in_ledger: { tone: "action", text: "Not in the ledger" },
  no_stripe_ref: { tone: "watch", text: "No Stripe id" },
};

// Days are UTC days here and in the daily check, so both look at the same hours.
const DAY_MS = 86_400_000;
const dayString = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayOr = (v: string, fallback: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : fallback);

const runProblems = (r: RunRow) => r.varianceCount + r.unbalancedCount + r.unconfirmedCount;

function lastRunText(r: RunRow): string {
  if (r.failed) return "It didn't finish, so there's no result.";
  const problems = runProblems(r);
  return `${r.matched} matched, ${problems} ${problems === 1 ? "problem" : "problems"}.${r.incomplete ? " It couldn't check everything." : ""}`;
}

function Reconcile({ isSuper, from: startDay, to: endDay, onJournal }: { isSuper: boolean; from: string; to: string; onJournal: (id: string) => void }) {
  const last = useApi<ListResponse>("/api/admin/market/ledger");
  const lastRun = last.state.status === "ready" ? last.state.data.lastRun : null;
  const openDays = last.state.status === "ready" ? last.state.data.openDays : [];
  const [from, setFrom] = useState(() => dayOr(startDay, dayString(Date.now() - 6 * DAY_MS)));
  const [to, setTo] = useState(() => dayOr(endDay, dayString(Date.now())));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<LedgerReconciliation | null>(null);
  const [version, setVersion] = useState(0);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    const start = Date.parse(from);
    const end = Date.parse(to) + DAY_MS; // the end day counts too
    if (!(end > start)) return setError("The end date is before the start date.");
    setBusy(true);
    setError(null);
    setReport(null);
    const res = await apiRequest<{ report: LedgerReconciliation }>("/api/admin/market/ledger/reconcile", { method: "POST", body: { from: new Date(start).toISOString(), to: new Date(end).toISOString() } });
    setBusy(false);
    setVersion((v) => v + 1);
    last.reload();
    if (!res.ok) return setError(res.error);
    setReport(res.data.report);
  }

  return (
    <div className="space-y-6">
      <form onSubmit={run} className={`${cardCls} mx-auto max-w-3xl`} aria-label="Compare the ledger with Stripe">
        <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Does the ledger match Stripe?</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">This reads both sides and lists any differences. It doesn&apos;t change either one. Simulated entries are left out and counted. Yesterday is checked automatically every night, and admins get a notification if something doesn&apos;t match or the check can&apos;t finish.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="r-from" className={labelCls}>From</label>
            <input id="r-from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} disabled={!isSuper} className={inputCls} />
          </div>
          <div>
            <label htmlFor="r-to" className={labelCls}>To</label>
            <input id="r-to" type="date" required value={to} onChange={(e) => setTo(e.target.value)} disabled={!isSuper} className={inputCls} />
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">Up to 31 days at a time. Days start and end at midnight UTC.</p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryBtn} disabled={!isSuper || busy}>{busy ? "Comparing..." : "Compare"}</button>
          <SuperAdminNote isSuper={isSuper} what="run this" />
        </div>
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
        {lastRun && (
          <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-300" data-testid="last-run">
            {lastRun.automatic ? "Last run, by the daily check, " : "Last run "}{fmtDateTime(lastRun.ranAt)}: {lastRunText(lastRun)}
          </p>
        )}
        {openDays.length > 0 && (
          <p role="status" data-testid="open-check-days" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            Not fully checked yet: {openDays.join(", ")}. The daily check keeps trying {openDays.length === 1 ? "this day" : "these days"}, or a Super Admin can run {openDays.length === 1 ? "it" : "them"} here.
          </p>
        )}
      </form>
      {report && <Report report={report} onJournal={onJournal} />}
      <CheckHistory isSuper={isSuper} version={version} onRun={(r) => { setError(null); setReport(r); last.reload(); }} />
    </div>
  );
}

const utcDay = (iso: string) => iso.slice(0, 10);
/** `to` isn't part of the range, so the last day is the one before it. */
const rangeText = (r: RunRow) => r.day ?? utcDay(r.from) + " to " + utcDay(new Date(Date.parse(r.to) - 1).toISOString());

function RunChip({ run }: { run: RunRow }) {
  if (run.failed) return <StatusChip tone="action">Failed</StatusChip>;
  if (runProblems(run) + run.testProblemCount > 0) return <StatusChip tone="action">Has problems</StatusChip>;
  if (run.incomplete) return <StatusChip tone="watch">Not finished</StatusChip>;
  if (run.stripeSimulated) return <StatusChip tone="neutral">Simulated</StatusChip>;
  return <StatusChip tone="ok">Clean</StatusChip>;
}

function CheckHistory({ isSuper, version, onRun }: { isSuper: boolean; version: number; onRun: (report: LedgerReconciliation | null) => void }) {
  const [page, setPage] = useState(1);
  const { state, reload } = useApi<{ runs: RunRow[]; total: number; page: number; pageSize: number }>("/api/admin/market/reconcile-runs?page=" + page + "&v=" + version);
  const [day, setDay] = useState(() => dayString(Date.now() - DAY_MS));
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function runDay(e: React.FormEvent) {
    e.preventDefault();
    setBusy("run");
    setMessage(null);
    const res = await apiRequest<{ failed: boolean; report: LedgerReconciliation | null }>("/api/admin/market/reconcile-runs", { method: "POST", body: { day } });
    setBusy(null);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    setMessage(res.data.failed ? { ok: false, text: "The check for " + day + " failed, so there's no result. It's saved as failed. Try again in a minute." } : { ok: true, text: "Checked " + day + ". The result is above." });
    onRun(res.data.report);
    setPage(1);
    reload();
  }

  async function show(run: RunRow) {
    setBusy(run.id);
    setMessage(null);
    const res = await apiRequest<{ run: { report: LedgerReconciliation | null } }>("/api/admin/market/reconcile-runs?id=" + encodeURIComponent(run.id));
    setBusy(null);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    setMessage({ ok: true, text: "The saved result for " + rangeText(run) + " is above. Long lists are cut to the first 100." });
    onRun(res.data.run.report);
  }

  return (
    <section aria-labelledby="history-title" data-testid="check-history" className={cardCls}>
      <h2 id="history-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Check history</h2>
      <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-300">
        Every check is kept, also the ones that failed. The <Link href="/admin/market/launch-gate" className="underline">launch gate</Link> counts clean days in a row, using the latest check of each day.
      </p>
      <form onSubmit={runDay} className="mt-4 flex flex-wrap items-end gap-3" aria-label="Run the daily check for one day">
        <div>
          <label htmlFor="run-day" className={labelCls}>Day (UTC)</label>
          <input id="run-day" type="date" required value={day} max={dayString(Date.now() - DAY_MS)} onChange={(e) => setDay(e.target.value)} disabled={!isSuper} className={inputCls} />
        </div>
        <button type="submit" className={quietBtn} disabled={!isSuper || busy !== null}>{busy === "run" ? "Checking..." : "Run for a day"}</button>
        <SuperAdminNote isSuper={isSuper} what="run a check" />
      </form>
      <div role="status">{message && <p className={`mt-3 text-sm font-semibold ${message.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>}</div>
      {state.status === "error" && <div className="mt-4"><ErrorState message={state.error} onRetry={reload} /></div>}
      {state.status === "ready" && state.data.runs.length === 0 && <div className="mt-4"><EmptyState title="No checks yet.">The first one shows up here after the first real payment, or when a Super Admin runs one.</EmptyState></div>}
      {(state.status === "loading" || (state.status === "ready" && state.data.runs.length > 0)) && (
        <div className="mt-4 overflow-x-auto" aria-busy={state.status === "loading"}>
          <table className="w-full min-w-[44rem] text-sm">
            <caption className="sr-only">Checks of the ledger against Stripe, newest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Day (UTC)</th>
                <th scope="col" className={thCls}>Result</th>
                <th scope="col" className={`${thCls} text-right`}>Matched</th>
                <th scope="col" className={`${thCls} text-right`}>Problems</th>
                <th scope="col" className={`${thCls} text-right`}>Differences</th>
                <th scope="col" className={thCls}>Run</th>
                <th scope="col" className={thCls}><span className="sr-only">Report</span></th>
              </tr>
            </thead>
            {state.status !== "ready" ? <SkeletonRows rows={5} cols={7} /> : (
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {state.data.runs.map((r) => (
                  <tr key={r.id}>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{rangeText(r)}</td>
                    <td className={tdCls}><RunChip run={r} /></td>
                    <td className={`${tdCls} text-right tabular-nums`}>{r.failed ? "None" : r.matched}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{r.failed ? "Unknown" : runProblems(r)}{r.testProblemCount > 0 && <span className="block text-xs text-slate-500 dark:text-slate-400">{r.testProblemCount} for test sellers</span>}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{r.failed ? "Unknown" : fmtCents(r.totalVarianceCents)}</td>
                    <td className={tdCls}>{fmtDateTime(r.ranAt)}<span className="block text-xs text-slate-500 dark:text-slate-400">{r.automatic ? "Nightly check" : r.ranByName ?? "An admin"}</span></td>
                    <td className={tdCls}>{!r.failed && <button type="button" className={quietBtn} disabled={busy !== null} onClick={() => show(r)}>Show<span className="sr-only"> the result for {rangeText(r)}</span></button>}</td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      )}
      {state.status === "ready" && state.data.total > state.data.pageSize && (
        <div className="mt-4 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-300">
          <button type="button" className={quietBtn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</button>
          <span>Page {page} of {Math.ceil(state.data.total / state.data.pageSize)}</span>
          <button type="button" className={quietBtn} disabled={page * state.data.pageSize >= state.data.total} onClick={() => setPage(page + 1)}>Older</button>
        </div>
      )}
    </section>
  );
}

const sectionProblems = (s: ReconcileSection) => s.variances.length + s.unbalanced.length + s.unconfirmed.length;

function Report({ report, onJournal }: { report: LedgerReconciliation; onJournal: (id: string) => void }) {
  const problems = sectionProblems(report);
  const { test } = report;
  const missing = report.variances.filter((v) => v.status === "missing_in_ledger").length;
  const headline =
    report.totalVarianceCents > 0 ? `${fmtCents(report.totalVarianceCents)} in differences`
    : problems > 0 ? `${problems} ${problems === 1 ? "thing" : "things"} to look into`
    : report.incomplete ? "No differences in the part we checked"
    : report.matched === 0 ? "Nothing to compare in these dates" : "Everything matches";
  const facts = [["Matched", report.matched], ["Different", report.variances.length - missing], ["Not in the ledger", missing], ["Not checked", report.unchecked], ["Simulated, left out", report.simulatedSkipped]] as const;
  return (
    <section aria-labelledby="report-title" aria-live="polite" data-testid="reconcile-report">
      <div className="mb-4 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10">
        <p className="text-xs font-extrabold uppercase tracking-wider text-amber">Result</p>
        <h2 id="report-title" className="mt-1 font-display text-2xl font-normal">{headline}</h2>
        <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {facts.map(([label, n]) => <div key={label}><dt className="text-white/70">{label}</dt><dd className="text-lg font-bold tabular-nums">{n}</dd></div>)}
        </dl>
      </div>
      {report.incomplete && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          We couldn&apos;t check all of it. Either there was too much activity or Stripe didn&apos;t answer. Run it again, and pick fewer days if that doesn&apos;t help.
          {report.unchecked > 0 && ` ${report.unchecked} ${report.unchecked === 1 ? "item" : "items"} didn't match at first and still ${report.unchecked === 1 ? "needs" : "need"} a closer look.`}
        </p>
      )}
      <Problems section={report} onJournal={onJournal} />
      {report.otherStripe.count > 0 && (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-300">
          Stripe also has {report.otherStripe.count} other {report.otherStripe.count === 1 ? "transaction" : "transactions"} in these dates that the ledger doesn&apos;t mention. Memberships and book sales go through the same account, so that&apos;s usually fine.
        </p>
      )}
      {(test.matched > 0 || sectionProblems(test) > 0) && (
        <section aria-labelledby="test-report-title" data-testid="reconcile-test-sellers" className="mt-8 border-t border-slate-200 pt-6 dark:border-slate-700">
          <h2 id="test-report-title" className="flex flex-wrap items-center gap-2 font-display text-xl font-normal text-slate-900 dark:text-slate-100">Test sellers <TestBadge /></h2>
          <p className="mb-3 mt-1 text-sm text-slate-500 dark:text-slate-300">
            {test.matched} matched, {test.variances.length} didn&apos;t{test.totalVarianceCents > 0 && ` (${fmtCents(test.totalVarianceCents)})`}. None of this is in the figures above.
          </p>
          <Problems section={test} onJournal={onJournal} />
        </section>
      )}
    </section>
  );
}

const orderLinkCls = "font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200";

function Problems({ section, onJournal }: { section: ReconcileSection; onJournal: (id: string) => void }) {
  return (
    <>
      {section.unbalanced.length > 0 && (
        <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
          <p className="font-semibold">Some journals don&apos;t add up to zero. That should never happen, so look into these first.</p>
          <ul className="mt-1 list-disc pl-5">{section.unbalanced.map((u) => <li key={u.journalId}><button type="button" className="break-all font-mono text-xs underline" onClick={() => onJournal(u.journalId)}>{u.journalId}</button> is off by {fmtCents(u.offByCents)}</li>)}</ul>
        </div>
      )}
      {section.unconfirmed.length > 0 && (
        <div data-testid="unconfirmed-reversals" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-semibold">A refund failed, and we don&apos;t know if Stripe had already taken the money back from the seller.</p>
          <p className="mt-1">The daily run keeps asking Stripe. If one stays here for more than a day, look up the transfer in Stripe.</p>
          <ul className="mt-2 list-disc pl-5">
            {section.unconfirmed.map((u) => <li key={u.reversalId}>{fmtCents(u.amountCents)} on <Link href={adminOrderPath(u.orderId)} className="underline">this order</Link>, transfer <span className="break-all font-mono text-xs">{u.stripeTransferId}</span></li>)}
          </ul>
        </div>
      )}
      {section.variances.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <table className="w-full min-w-[52rem] text-sm">
            <caption className="sr-only">Differences between the ledger and Stripe</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>Problem</th>
                <th scope="col" className={thCls}>Journal</th>
                <th scope="col" className={thCls}>Stripe id</th>
                <th scope="col" className={thCls}>Order</th>
                <th scope="col" className={`${thCls} text-right`}>Ledger</th>
                <th scope="col" className={`${thCls} text-right`}>Stripe</th>
                <th scope="col" className={`${thCls} text-right`}>Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {section.variances.map((v) => {
                const t = VARIANCE_TEXT[v.status as Exclude<ReconcileStatus, "matched">];
                return (
                  <tr key={(v.stripeRef ?? "") + v.journalIds.join()}>
                    <td className={tdCls}><StatusChip tone={t.tone}>{t.text}</StatusChip></td>
                    <td className={tdCls}>
                      {v.journalIds.length === 0 ? "None" : v.journalIds.map((j) => <button key={j} type="button" className="block break-all text-left font-mono text-xs underline-offset-2 hover:underline" onClick={() => onJournal(j)}>{j}</button>)}
                    </td>
                    <td className={`${tdCls} break-all font-mono text-xs`}>{v.stripeRef ?? "None"}{v.transferGroup && <span className="block text-slate-500 dark:text-slate-400">{v.transferGroup}</span>}</td>
                    <td className={tdCls}>{v.orderId ? <Link href={adminOrderPath(v.orderId)} className={orderLinkCls}>Open</Link> : "Unknown"}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{fmtCents(v.ledgerCents)}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{fmtCents(v.stripeCents)}</td>
                    <td className={`${tdCls} text-right font-semibold tabular-nums`}>{fmtCents(v.varianceCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function CommissionOwed() {
  const { state, reload } = useApi<CommissionPayable>("/api/admin/market/ledger/commission");
  if (state.status === "error") return <ErrorState message={state.error} onRetry={reload} />;
  if (state.status === "loading") return <table className="w-full" aria-busy="true"><SkeletonRows rows={4} cols={2} /></table>;
  const { real, test, simulated } = state.data;
  return (
    <div className="space-y-6">
      <section aria-labelledby="commission-title" data-testid="commission-payable">
        <div className="mb-4 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10">
          <p className="text-xs font-extrabold uppercase tracking-wider text-amber">Commission payable</p>
          <h2 id="commission-title" className="mt-1 font-display text-3xl font-normal tabular-nums">{fmtCents(real.totalCents)}</h2>
          <p className="mt-2 max-w-2xl text-sm text-white/80">
            Marketplace commission that affiliates have earned and we haven&apos;t paid yet. It includes commission that still has to be approved.
          </p>
          <Link href="/admin/commissions" className="mt-3 inline-block text-sm font-semibold text-amber underline-offset-2 hover:underline">Go to the payout queue</Link>
        </div>
        {real.rows.length === 0 ? <EmptyState title="No affiliate is owed anything.">Balances show up here when someone buys with an affiliate&apos;s code.</EmptyState> : <CommissionTable group={real} caption="Commission owed to each affiliate" />}
      </section>
      {test.rows.length > 0 && <SideGroup title="Test sellers" note="From sales by test sellers. It isn't part of the total above." group={test} testId="commission-test" />}
      {simulated.rows.length > 0 && <SideGroup title="Simulated sales" note="No real money was involved. It isn't part of the total above." group={simulated} testId="commission-simulated" />}
    </div>
  );
}

function SideGroup({ title, note, group, testId }: { title: string; note: string; group: CommissionGroup; testId: string }) {
  return (
    <section aria-label={title} data-testid={testId}>
      <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">{title}: {fmtCents(group.totalCents)}</h2>
      <p className="mb-3 text-sm text-slate-500 dark:text-slate-300">{note}</p>
      <CommissionTable group={group} caption={title} />
    </section>
  );
}

function CommissionTable({ group, caption }: { group: CommissionGroup; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
      <table className="w-full min-w-[28rem] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-slate-50 dark:bg-slate-900">
          <tr>
            <th scope="col" className={thCls}>Affiliate</th>
            <th scope="col" className={`${thCls} text-right`}>Owed</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
          {group.rows.map((r) => (
            <tr key={r.affiliateId}>
              <td className={tdCls}><Link href={`/admin/affiliates/${r.affiliateId}`} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">{r.affiliate}</Link></td>
              <td className={`${tdCls} text-right font-semibold tabular-nums`}>
                {fmtCents(r.cents)}
                {r.cents < 0 && <span className="block text-xs font-normal text-slate-500 dark:text-slate-400">Paid, then the buyer was refunded</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type CheckReason = AccrualBlockReason | "CODE_NOT_USABLE";

interface CheckResult {
  code: string;
  codeUsable: boolean;
  affiliateId: string;
  affiliateName: string | null;
  sellerName: string;
  allowed: boolean;
  reason: CheckReason | null;
  sample: { listCents: number; feeCents: number; commissionCents: number } | null;
}

const REASON_TEXT: Record<CheckReason, string> = {
  SELLER_OWNER: "This code belongs to the seller's owner. Sellers don't earn commission on their own items.",
  SELLER_MEMBER: "This code belongs to someone on the seller's team. Team members don't earn commission on the seller's items.",
  SHARED_PAYOUT_ACCOUNT: "The code's owner and the seller are paid through the same Stripe account.",
  SELF_REFERRAL: "The buyer owns this code.",
  NO_RULE: "The code's owner has no Marketplace commission rule. Other rules, including catch-all ones, don't count here.",
  RULE_NOT_PERCENTAGE: "The Marketplace rule is a flat amount. It has to be a percentage.",
  AFFILIATE_NOT_ACTIVE: "The code's owner isn't an active affiliate.",
  CODE_NOT_USABLE: "Buyers can't use this code right now. It's switched off, not started yet, expired, used up or missing its Stripe coupon.",
};

function CommissionCheck() {
  const [code, setCode] = useState("");
  const [sellerId, setSellerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    const res = await apiRequest<CheckResult>("/api/admin/market/commission-check", { method: "POST", body: { code, sellerId } });
    setBusy(false);
    if (res.ok) setResult(res.data);
    else setError(res.error);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <form onSubmit={check} className={cardCls} aria-label="Commission check">
        <h2 className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Would this code earn commission?</h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Pick a promo code and a seller to see the answer a real sale would get. No sale is made, but the check goes in the audit log.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="c-code" className={labelCls}>Promo code</label>
            <input id="c-code" required maxLength={60} autoComplete="off" value={code} onChange={(e) => { setCode(e.target.value); setResult(null); }} className={`${inputCls} uppercase`} />
          </div>
          <SellerPicker value={sellerId || null} onPick={(id) => { setSellerId(id); setResult(null); }} />
        </div>
        <button type="submit" className={`${primaryBtn} mt-4`} disabled={busy || !code.trim() || !sellerId}>{busy ? "Checking..." : "Check"}</button>
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
      </form>

      <div aria-live="polite">
        {result && (
          <section data-testid="commission-check-result" className={cardCls}>
            <StatusChip tone={result.allowed ? "ok" : "action"}>{result.allowed ? "Allowed" : "Blocked"}</StatusChip>
            <h3 className="mt-2 text-lg font-bold text-slate-900 dark:text-slate-100">
              {result.code} {result.allowed ? "earns" : "doesn't earn"} commission on {result.sellerName}&apos;s items
            </h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {result.reason
                ? REASON_TEXT[result.reason] + (result.codeUsable ? " A buyer using the code still gets the discount." : "")
                : result.sample
                  ? `On a ${fmtCents(result.sample.listCents)} item our fee is ${fmtCents(result.sample.feeCents)}, and ${fmtCents(result.sample.commissionCents)} of that goes to the code's owner.`
                  : "There are no global terms in effect yet, so we can't show an amount."}
            </p>
            {!result.codeUsable && result.reason !== "CODE_NOT_USABLE" && <p className="mt-2 text-sm font-semibold text-amber-800 dark:text-amber-200">{REASON_TEXT.CODE_NOT_USABLE}</p>}
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              There&apos;s no buyer in this check. In a real sale, buying with your own code also blocks the commission.
            </p>
            <Link href={`/admin/affiliates/${result.affiliateId}`} className="mt-3 inline-block text-sm font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">
              Open {result.affiliateName ?? "the code's owner"}
            </Link>
          </section>
        )}
      </div>
    </div>
  );
}

AdminLedgerPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminLedgerPage;
