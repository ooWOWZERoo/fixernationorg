import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, SuperAdminNote, apiRequest, cardCls, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { DRILLS, drillStanding, type DrillId, type DrillStanding } from "@/lib/market/drills-core";
import { adminOrderPath } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

interface Run {
  id: string;
  seq: number;
  drill: string;
  environment: string;
  stripeMode: string;
  simulated: boolean;
  result: "PASS" | "FAIL";
  orderRef: string | null;
  notes: string;
  ranBy: string;
  ranAt: string;
}

const STANDING: Record<DrillStanding, { tone: Tone; text: string }> = {
  passed: { tone: "ok", text: "Passed" },
  failed: { tone: "action", text: "Failed" },
  only_simulated: { tone: "watch", text: "Simulated only" },
  not_run: { tone: "neutral", text: "Not run" },
};

const DrillsPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const { state, reload } = useApi<{ runs: Run[] }>("/api/admin/market/drills");
  const [picked, setPicked] = useState<DrillId>("D1");
  const runs = state.status === "ready" ? state.data.runs : [];
  const here = runs.filter((r) => r.environment === market.environment);
  const passed = DRILLS.filter((d) => drillStanding(here, d.id) === "passed").length;

  function pick(id: DrillId) {
    setPicked(id);
    document.getElementById("drill-form")?.scrollIntoView({ block: "start" });
    document.getElementById("d-result")?.focus();
  }

  return (
    <div>
      <Head><title>Launch drills | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/drills"
        title="Launch drills"
        intro="Twelve things to try with real Stripe before the marketplace opens. On the Preview site that means test mode. On the production site it means live mode, with real cards and real money. Run one by hand, then write down here how it went. Nothing on this page runs a drill or moves money."
      />
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status !== "error" && (
        <>
          <section aria-labelledby="drill-sum" className="mb-6 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10" data-testid="drill-summary">
            <p className="text-xs font-extrabold uppercase tracking-wider text-amber">On this site ({market.environment})</p>
            <h2 id="drill-sum" className="mt-1 font-display text-3xl font-normal tabular-nums">{state.status === "ready" ? passed + " of " + DRILLS.length + " passed" : "Loading..."}</h2>
            <p className="mt-2 max-w-2xl text-sm text-white/80">Only the latest result of each drill counts. Runs on the other site don&apos;t count here. A pass with simulated Stripe is kept, but it doesn&apos;t count.</p>
            <Link href="/admin/market/launch-gate" className="mt-3 inline-block text-sm font-semibold text-amber underline-offset-2 hover:underline">See what the launch gate still needs</Link>
          </section>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
            <table className="w-full min-w-[48rem] text-sm">
              <caption className="sr-only">The twelve drills and where each one stands</caption>
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th scope="col" className={thCls}>Drill</th>
                  <th scope="col" className={thCls}>What to try</th>
                  <th scope="col" className={thCls}>What it must show</th>
                  <th scope="col" className={thCls}>Now</th>
                  <th scope="col" className={thCls}><span className="sr-only">Record</span></th>
                </tr>
              </thead>
              {state.status !== "ready" ? <SkeletonRows rows={12} cols={5} /> : (
                <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                  {DRILLS.map((d) => {
                    const s = STANDING[drillStanding(here, d.id)];
                    return (
                      <tr key={d.id}>
                        <th scope="row" className={`${tdCls} text-left font-bold tabular-nums`}>{d.id}</th>
                        <td className={tdCls}>{d.scenario}</td>
                        <td className={tdCls}>{d.show}</td>
                        <td className={`${tdCls} whitespace-nowrap`}><StatusChip tone={s.tone}>{s.text}</StatusChip></td>
                        <td className={tdCls}>{isSuper && <button type="button" className={quietBtn} onClick={() => pick(d.id)}>Record<span className="sr-only"> a result for {d.id}</span></button>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              )}
            </table>
          </div>
          {isSuper ? <DrillForm drill={picked} onDrill={setPicked} onSaved={reload} /> : <div className="mt-6"><SuperAdminNote isSuper={isSuper} what="record a result" /></div>}
          {state.status === "ready" && <History runs={runs} />}
        </>
      )}
    </div>
  );
};

function DrillForm({ drill, onDrill, onSaved }: { drill: DrillId; onDrill: (d: DrillId) => void; onSaved: () => void }) {
  const [result, setResult] = useState<"" | "PASS" | "FAIL">("");
  const [orderRef, setOrderRef] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await apiRequest("/api/admin/market/drills", { method: "POST", body: { drill, result, orderRef: orderRef.trim() || null, notes } });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    setMessage({ ok: true, text: drill + " is saved." });
    setResult("");
    setOrderRef("");
    setNotes("");
    onSaved();
  }

  return (
    <form id="drill-form" onSubmit={save} className={`${cardCls} mx-auto mt-6 max-w-3xl scroll-mt-24`} aria-labelledby="drill-form-title">
      <h2 id="drill-form-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Record a result</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-300">Results can&apos;t be edited or deleted. If you got one wrong, add another.</p>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="d-drill" className={labelCls}>Drill</label>
          <select id="d-drill" value={drill} onChange={(e) => onDrill(e.target.value as DrillId)} className={inputCls}>
            {DRILLS.map((d) => <option key={d.id} value={d.id}>{d.id}: {d.scenario}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="d-result" className={labelCls}>Result</label>
          <select id="d-result" required value={result} onChange={(e) => setResult(e.target.value as "PASS" | "FAIL")} className={inputCls}>
            <option value="" disabled>Choose one</option>
            <option value="PASS">Pass</option>
            <option value="FAIL">Fail</option>
          </select>
        </div>
      </div>
      <div className="mt-4">
        <label htmlFor="d-order" className={labelCls}>Order id</label>
        <input id="d-order" value={orderRef} onChange={(e) => setOrderRef(e.target.value)} required={result === "PASS"} maxLength={100} aria-describedby="d-order-help" className={inputCls} />
        <p id="d-order-help" className="mt-1 text-xs text-slate-500 dark:text-slate-400">The id at the top of the order page. A pass needs one, so we can tell a real Stripe payment from a simulated one. In live mode it has to be an order paid with a real card.</p>
      </div>
      <div className="mt-4">
        <label htmlFor="d-notes" className={labelCls}>Notes</label>
        <textarea id="d-notes" required minLength={5} maxLength={4000} rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What you did, what you saw, and any other orders you used" className={inputCls} />
      </div>
      <button type="submit" className={`${primaryBtn} mt-4`} disabled={busy || result === "" || notes.trim().length < 5}>{busy ? "Saving..." : "Save result"}</button>
      <div role="status">{message && <p className={`mt-3 text-sm font-semibold ${message.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>}</div>
    </form>
  );
}

function History({ runs }: { runs: Run[] }) {
  return (
    <section aria-labelledby="drill-history" className="mt-8" data-testid="drill-history">
      <h2 id="drill-history" className="mb-3 font-display text-xl font-normal text-slate-900 dark:text-slate-100">History</h2>
      {runs.length === 0 ? <EmptyState title="No drill has been recorded.">Start with D1. It gives you an order the later drills can use.</EmptyState> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <table className="w-full min-w-[48rem] text-sm">
            <caption className="sr-only">Every recorded drill result, newest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                <th scope="col" className={thCls}>When</th>
                <th scope="col" className={thCls}>Drill</th>
                <th scope="col" className={thCls}>Result</th>
                <th scope="col" className={thCls}>Site and Stripe mode</th>
                <th scope="col" className={thCls}>Order</th>
                <th scope="col" className={thCls}>Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className={tdCls}>{fmtDateTime(r.ranAt)}<span className="block text-xs text-slate-500 dark:text-slate-400">{r.ranBy}</span></td>
                  <td className={`${tdCls} font-bold`}>{r.drill}</td>
                  <td className={tdCls}><StatusChip tone={r.result === "PASS" ? "ok" : "action"}>{r.result === "PASS" ? "Pass" : "Fail"}</StatusChip></td>
                  <td className={tdCls}>{r.environment}, {r.stripeMode} {r.simulated && <SimulatedBadge />}</td>
                  <td className={tdCls}>{r.orderRef ? <Link href={adminOrderPath(r.orderRef)} className="break-all font-mono text-xs text-navy underline-offset-2 hover:underline dark:text-sky-200">{r.orderRef}</Link> : "None"}</td>
                  <td className={`${tdCls} max-w-md whitespace-pre-wrap break-words`}>{r.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

DrillsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default DrillsPage;
