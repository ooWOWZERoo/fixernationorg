import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import {
  ConfirmDialog, ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, SuperAdminNote, apiRequest, cardCls, dangerBtn, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn, useApi,
} from "@/components/admin/market/ui";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { MIN_EVIDENCE, MIN_REFERENCE, type CheckState } from "@/lib/market/gate-core";
import type { MarketFlagKey } from "@/lib/market/flags-core";
import type { GateItemView, GateView, SignoffView } from "@/lib/market/launch-gate";
import type { NextPageWithLayout } from "@/types/next";

const CHECK: Record<CheckState, { tone: Tone; text: string }> = {
  met: { tone: "ok", text: "OK" },
  not_met: { tone: "action", text: "Not yet" },
  typed: { tone: "watch", text: "You fill in" },
};

const SWITCH: Partial<Record<MarketFlagKey, string>> = { "market.checkoutEnabled": "Checkout", "market.bookingEnabled": "Service bookings", "market.headerLink": "Header link" };

const LaunchGatePage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const { state, reload, refreshing } = useApi<GateView>("/api/admin/market/launch-gate");
  const [saved, setSaved] = useState<GateView | null>(null);
  const gate = state.status === "ready" ? saved ?? state.data : null;
  const signed = gate ? 6 - gate.unsigned.length : 0;

  return (
    <div className="mx-auto max-w-3xl">
      <Head><title>Launch gate | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/launch-gate"
        title="Launch gate"
        intro="Six things have to be true before the marketplace opens. The system checks what it can, and a Super Admin signs each one. Signing turns nothing on."
        actions={<button type="button" className={quietBtn} disabled={refreshing} onClick={() => { setSaved(null); reload(); }}>{refreshing ? "Checking..." : "Check again"}</button>}
      />
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "loading" && <table className="w-full" aria-busy="true"><SkeletonRows rows={6} cols={2} /></table>}
      {gate && (
        <>
          <section aria-labelledby="gate-sum" data-testid="gate-summary" className="mb-6 rounded-2xl bg-navy p-6 text-white dark:bg-navy-dark dark:ring-1 dark:ring-white/10">
            <p className="text-xs font-extrabold uppercase tracking-wider text-amber">On this site ({gate.environment})</p>
            <h2 id="gate-sum" className="mt-1 font-display text-3xl font-normal tabular-nums">{signed} of 6 signed</h2>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/20" aria-hidden="true"><div className="h-full rounded-full bg-amber" style={{ width: (signed / 6) * 100 + "%" }} /></div>
            <p className="mt-3 max-w-2xl text-sm text-white/80">
              {!gate.production
                ? "Signing here is practice. It never opens the production site, which has its own six sign-offs."
                : gate.unsigned.length > 0
                  ? "Checkout, service bookings and the header link can't be turned on yet."
                  : "Checkout, service bookings and the header link can now be turned on from the Marketplace page."}
            </p>
            {gate.production && <p className="mt-2 max-w-2xl text-sm text-white/80">The production site also has a separate lock, set outside this admin. The marketplace stays hidden until that one is opened too.</p>}
          </section>
          {gate.onWithoutSignoff.length > 0 && (
            <div role="alert" data-testid="gate-switch-on" className="mb-6 rounded-2xl border border-red-300 bg-red-50 p-5 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-100">
              <h2 className="font-bold">A switch is on without all six sign-offs</h2>
              <ul className="mt-2 list-disc pl-5 text-sm">{gate.onWithoutSignoff.map((key) => <li key={key}>{SWITCH[key] ?? key}</li>)}</ul>
              <p className="mt-2 text-sm">Turn it off under Switches on the <Link href="/admin/market#flags-title" className="font-semibold underline">Marketplace page</Link>, and leave it off until everything here is signed. Nothing turns it off for you.</p>
            </div>
          )}
          <SuperAdminNote isSuper={isSuper} what="sign an item or take a sign-off back" />
          <ol className="mt-4 space-y-5">
            {gate.items.map((item) => <Item key={item.item} item={item} isSuper={isSuper} onSaved={setSaved} />)}
          </ol>
        </>
      )}
    </div>
  );
};

function Item({ item, isSuper, onSaved }: { item: GateItemView; isSuper: boolean; onSaved: (g: GateView) => void }) {
  const [evidence, setEvidence] = useState("");
  const [reference, setReference] = useState("");
  const [target, setTarget] = useState("");
  const [why, setWhy] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSigned = item.latest?.status === "SIGNED";
  const id = "gate-" + item.item;
  const ready = evidence.trim().length >= MIN_EVIDENCE && (!item.needsReference || reference.trim().length >= MIN_REFERENCE) && (!item.needsTarget || target.trim().length >= MIN_REFERENCE);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const res = await apiRequest<GateView>("/api/admin/market/launch-gate/sign", { method: "POST", body: { item: item.item, ...body } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setEvidence("");
    setReference("");
    setTarget("");
    setWhy("");
    setAsking(false);
    onSaved(res.data);
  }

  return (
    <li className={cardCls} data-testid={id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="max-w-xl font-display text-xl font-normal text-slate-900 dark:text-slate-100">{item.item}. {item.title}</h2>
        {isSigned ? <StatusChip tone="ok">Signed</StatusChip> : <StatusChip tone={item.state === "met" ? "watch" : "action"}>{item.state === "met" ? "Ready to sign" : "Not ready"}</StatusChip>}
      </div>
      <ul className="mt-4 space-y-2 text-sm text-slate-700 dark:text-slate-200">
        {item.checks.map((c) => (
          <li key={c.text} className="flex items-start gap-3">
            <span className="w-24 shrink-0"><StatusChip tone={CHECK[c.state].tone}>{CHECK[c.state].text}</StatusChip></span>
            <span className="min-w-0 break-words">{c.text}</span>
          </li>
        ))}
      </ul>
      {isSigned && item.state === "not_met" && (
        <p role="status" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          This was signed, but something above isn&apos;t right any more. The sign-off still counts until someone takes it back.
        </p>
      )}
      <p className="mt-4 text-sm text-slate-600 dark:text-slate-300"><span className="font-semibold">What you confirm by signing:</span> {item.confirms}</p>
      {item.latest && <Signoff s={item.latest} />}

      {isSuper && isSigned && <button type="button" className={`${dangerBtn} mt-4`} onClick={() => { setError(null); setAsking(true); }}>Take the sign-off back<span className="sr-only"> for item {item.item}</span></button>}
      {isSuper && !isSigned && item.state === "met" && (
        <form className="mt-4 space-y-4 border-t border-slate-100 pt-4 dark:border-slate-700" onSubmit={(e) => { e.preventDefault(); send({ action: "sign", evidence, reference: item.needsReference ? reference : null, rollbackTarget: item.needsTarget ? target : null }); }}>
          <div>
            <label htmlFor={id + "-evidence"} className={labelCls}>What did you check?</label>
            <textarea id={id + "-evidence"} required rows={3} maxLength={4000} value={evidence} onChange={(e) => setEvidence(e.target.value)} className={inputCls} />
          </div>
          {item.needsReference && (
            <div>
              <label htmlFor={id + "-reference"} className={labelCls}>Where&apos;s the proof on the Preview site?</label>
              <input id={id + "-reference"} required maxLength={4000} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="A link, or the dates and order ids" className={inputCls} />
            </div>
          )}
          {item.needsTarget && (
            <div>
              <label htmlFor={id + "-target"} className={labelCls}>Deployment to go back to</label>
              <input id={id + "-target"} required maxLength={500} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="The Vercel deployment id or its web address" className={inputCls} />
            </div>
          )}
          {error && !asking && <p role="alert" className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
          <button type="submit" className={primaryBtn} disabled={busy || !ready}>{busy ? "Saving..." : "Sign item " + item.item}</button>
        </form>
      )}
      <ConfirmDialog open={asking} title={"Take back the sign-off for item " + item.item + "?"} confirmLabel="Take it back" tone="danger" busy={busy} error={error} confirmDisabled={why.trim().length < MIN_EVIDENCE} onCancel={() => setAsking(false)} onConfirm={() => send({ action: "withdraw", evidence: why })}>
        <p>This doesn&apos;t switch anything off. If checkout, bookings or the header link are already on, turn them off on the <Link href="/admin/market" className="underline">Marketplace page</Link>.</p>
        <label className="block">
          <span className={labelCls}>Why?</span>
          <textarea rows={3} maxLength={4000} value={why} onChange={(e) => setWhy(e.target.value)} className={inputCls} />
        </label>
      </ConfirmDialog>
      {item.history.length > 1 && (
        <details className="mt-4 text-sm text-slate-600 dark:text-slate-300">
          <summary className="cursor-pointer font-semibold">Earlier sign-offs ({item.history.length - 1})</summary>
          {item.history.slice(1).map((s) => <Signoff key={s.signedAt} s={s} />)}
        </details>
      )}
    </li>
  );
}

function Signoff({ s }: { s: SignoffView }) {
  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200">
      <p className="font-semibold">{s.status === "SIGNED" ? "Signed" : "Taken back"} by {s.signedBy}, {fmtDateTime(s.signedAt)}</p>
      <p className="mt-1 whitespace-pre-wrap break-words">{s.evidence}</p>
      {s.reference && <p className="mt-1 break-words"><span className="font-semibold">Proof:</span> {s.reference}</p>}
      {s.rollbackTarget && <p className="mt-1 break-words"><span className="font-semibold">Go back to:</span> {s.rollbackTarget}</p>}
    </div>
  );
}

LaunchGatePage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default LaunchGatePage;
