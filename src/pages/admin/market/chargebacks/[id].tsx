import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { AcceptLoss, Allocation, Evidence } from "@/components/admin/market/ChargebackAnswer";
import { ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, apiRequest, cardCls, fmtCents, fmtDateTime, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { attentionText, chargebackStatusText, reasonText } from "@/lib/market/chargeback-text";
import type { AdminChargeback } from "@/lib/market/chargeback-views";
import { FIELD_TEXT } from "@/lib/market/evidence";
import type { EvidenceField } from "@/lib/market/gateway/types";
import { ACCOUNT_TEXT, TRANSFER_TEXT, adminOrderPath, journalText } from "@/lib/market/order-text";
import type { BankDecision } from "@/lib/market/simulate-payment";
import type { NextPageWithLayout } from "@/types/next";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const linkCls = "font-semibold text-navy underline underline-offset-2 dark:text-sky-200";

const AdminChargebackPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const id = typeof router.query.id === "string" ? router.query.id : null;
  const url = id && "/api/admin/market/chargebacks/" + encodeURIComponent(id);
  const { state, reload } = useApi<{ chargeback: AdminChargeback }>(url);
  const c = state.status === "ready" ? state.data.chargeback : null;
  const answering = c !== null && c.stage === "respond" && !c.evidenceSubmittedAt && !c.can.own;
  const props = c && url ? { c, url, isSuper, reload } : null;
  return (
    <div>
      <Head><title>Bank dispute | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/chargebacks" title="Bank dispute" intro="What the bank wants to know, what we tell them, and what it does to the money." />
      {state.status === "loading" && <p className={mutedCls}>Loading...</p>}
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {c && props && (
        <div className="space-y-6">
          <Summary c={c} />
          {c.can.simulate.length > 0 && <Simulate {...props} />}
          {c.can.own && <p className={`${cardCls} text-sm text-slate-600 dark:text-slate-300`} data-testid="own-dispute">You&apos;re the buyer or on the seller&apos;s team for this order, so another admin has to handle this dispute.</p>}
          {c.can.allocate && <Allocation key={"a" + c.syncedAt} {...props} />}
          {answering && (c.can.submitProblem
            ? <p role="note" className={`${cardCls} text-sm text-slate-600 dark:text-slate-300`} data-testid="cannot-answer">{c.can.submitProblem}</p>
            : <Evidence key={"e" + c.evidence.version} {...props} />)}
          {!answering && c.evidence.characters > 0 && <SentEvidence c={c} />}
          {answering && !c.can.acceptProblem && <AcceptLoss {...props} />}
          <Money c={c} />
          <LedgerRows c={c} />
        </div>
      )}
    </div>
  );
};

function Summary({ c }: { c: AdminChargeback }) {
  const s = chargebackStatusText(c);
  const attention = attentionText(c.attention);
  const outcome = c.lateWinAt ? "The bank changed its mind after we had lost, and gave the money back." : c.lostAt ? (c.decision === "ACCEPT" ? "We accepted the loss" : "The bank decided for the buyer") + ". It went into the ledger " + fmtDateTime(c.lostAt) + "." : null;
  return (
    <section className={cardCls} aria-labelledby="dispute-title" data-testid="chargeback-summary">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2"><StatusChip tone={s.tone}>{s.text}</StatusChip>{c.simulated && <SimulatedBadge />}</p>
          <h2 id="dispute-title" className={`${h2Cls} mt-2`}>{reasonText(c.reason)}</h2>
          <p className={`${mutedCls} mt-1`}>{c.stage === "dropped" ? "The bank asked a question and closed it without a dispute." : c.isInquiry ? "The bank only asked a question so far. No money has moved, and a full refund of the order can still end it." : "Opened " + fmtDateTime(c.createdAt) + "."}{c.order.buyer && <> The buyer is {c.order.buyer.name ? c.order.buyer.name + ", " : ""}{c.order.buyer.email}.</>}</p>
          {c.stage === "respond" && !c.evidenceSubmittedAt && c.evidenceDueAt && <p className="mt-2 text-sm font-semibold text-slate-800 dark:text-slate-100" data-testid="due">Answer by {fmtDateTime(c.evidenceDueAt)}. Without an answer it&apos;s lost.</p>}
          {c.evidenceSubmittedAt && <p className={`${mutedCls} mt-2`}>Evidence sent {fmtDateTime(c.evidenceSubmittedAt)}{c.submittedBy && " by " + c.submittedBy}.</p>}
          {outcome && <p className={`${mutedCls} mt-2`}>{outcome}</p>}
        </div>
        <div className="text-right"><p className="font-display text-4xl tabular-nums text-slate-900 dark:text-white">{fmtCents(c.amountCents)}</p><p className={mutedCls}>disputed, of {fmtCents(c.order.totalCents)} paid</p></div>
      </div>
      {attention && <p role="note" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="attention">{attention}</p>}
      <p className="mt-4 flex flex-wrap gap-4 text-sm">
        <Link href={adminOrderPath(c.orderId)} className={linkCls}>See the order</Link>
        {c.stripeUrl && <a href={c.stripeUrl} target="_blank" rel="noreferrer" className={linkCls}>Open it in Stripe</a>}
      </p>
      <p className="mt-3 text-xs text-slate-500 dark:text-slate-300">Last checked with Stripe {fmtDateTime(c.syncedAt)}. <span className="break-all">{c.stripeDisputeId}, {c.stripeStatus}</span></p>
    </section>
  );
}

function SentEvidence({ c }: { c: AdminChargeback }) {
  return (
    <section className={cardCls} aria-labelledby="sent-title" data-testid="sent-evidence">
      <h2 id="sent-title" className={h2Cls}>{c.evidenceSubmittedAt ? "What we sent" : "Evidence we wrote"}</h2>
      <dl className="mt-3 space-y-3 text-sm">
        {Object.entries(c.evidence.fields).map(([k, v]) => <div key={k}><dt className={mutedCls}>{FIELD_TEXT[k as EvidenceField].label}</dt><dd className="whitespace-pre-wrap break-words text-slate-800 dark:text-slate-100">{v}</dd></div>)}
      </dl>
    </section>
  );
}

function Money({ c }: { c: AdminChargeback }) {
  const known = c.policy["disputes.lossBearer"] !== null;
  return (
    <section className={cardCls} aria-labelledby="money-title" data-testid="chargeback-money">
      <h2 id="money-title" className={h2Cls}>The money</h2>
      <p className={`${mutedCls} mt-1`}>The bank has taken {fmtCents(c.withdrawnCents)}{c.reinstatedCents > 0 && " and given back " + fmtCents(c.reinstatedCents)}. Stripe charged {fmtCents(c.feeCents)} for the dispute, and we carry that.{c.order.taxCents > 0 && " The order had " + fmtCents(c.order.taxCents) + " of sales tax, which a dispute doesn't change."}</p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <caption className="sr-only">Each seller&apos;s part of this dispute</caption>
          <thead className="bg-slate-50 dark:bg-slate-900"><tr>
            <th scope="col" className={thCls}>Seller</th>{["Disputed", c.lostAt ? "They pay" : "They'd pay if it's lost", "Reserve", "Owed to them"].map((h) => <th key={h} scope="col" className={`${thCls} text-right`}>{h}</th>)}<th scope="col" className={thCls}>Payout</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {c.parts.map((p) => {
              const num = `${tdCls} whitespace-nowrap text-right tabular-nums`;
              return (
                <tr key={p.id}>
                  <td className={tdCls}><span className="font-semibold">{p.shop}</span><span className="block text-xs text-slate-500 dark:text-slate-400">{p.items}</span></td>
                  <td className={num}>{p.amountCents === null ? "Not set" : fmtCents(p.amountCents)}</td>
                  <td className={num}>{p.sellerShareCents === null || !known ? "Not known" : fmtCents(p.sellerShareCents)}</td>
                  <td className={num}>{fmtCents(p.reserveCents)}</td>
                  <td className={num}>{fmtCents(p.owedCents)}</td>
                  <td className={tdCls}>{p.held ? <StatusChip tone="watch">On hold</StatusChip> : "Not held by this"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!known && <p className={`${mutedCls} mt-3`}>The policy doesn&apos;t say who pays for a lost dispute. <Link href="/admin/market/policy" className={linkCls}>Set it on the Policy page</Link>.</p>}
      {c.reversals.length > 0 && (
        <>
          <h3 className="mt-5 text-sm font-bold text-slate-700 dark:text-slate-200">Taken back from what we sent</h3>
          <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
            {c.reversals.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2"><StatusChip tone={TRANSFER_TEXT[r.status].tone}>{r.status === "SENT" ? "Taken back" : r.status === "FAILED" ? "Not taken back" : "Being taken back"}</StatusChip>{fmtCents(r.amountCents)} from {r.shop}{r.failure && ". " + r.failure}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}

function LedgerRows({ c }: { c: AdminChargeback }) {
  return (
    <section className={cardCls} aria-labelledby="ledger-title" data-testid="chargeback-ledger">
      <h2 id="ledger-title" className={h2Cls}>Ledger entries for this dispute</h2>
      {c.ledger.length === 0 ? <p className={`${mutedCls} mt-2`}>There are none. No money has moved.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">Ledger entries, oldest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900"><tr><th scope="col" className={thCls}>When</th><th scope="col" className={thCls}>What</th><th scope="col" className={thCls}>Account</th><th scope="col" className={`${thCls} text-right`}>Amount</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {c.ledger.map((e) => <tr key={e.id}><td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(e.createdAt)}</td><td className={tdCls}>{journalText(e.journalId)}{e.memo && <span className="block text-xs text-slate-500 dark:text-slate-400">{e.memo}</span>}</td><td className={tdCls}>{ACCOUNT_TEXT[e.account] ?? e.account}</td><td className={`${tdCls} whitespace-nowrap text-right tabular-nums`}>{fmtCents(e.amountCents)}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
      <p className={`${mutedCls} mt-3`}>A minus sign on &quot;Owed to sellers&quot; means we owe the seller more.</p>
    </section>
  );
}

const BANK: Record<BankDecision, string> = { win: "The bank decides for us", lose: "The bank decides for the buyer", escalate: "The question becomes a dispute", close_inquiry: "The bank closes its question" };

function Simulate({ c, url, reload }: { c: AdminChargeback; url: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(what: BankDecision) {
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/simulate", { method: "POST", body: { what } });
    setBusy(false);
    if (!r.ok) setError(r.error);
    reload();
  }
  return (
    <section className="rounded-xl border border-dashed border-violet-300 bg-violet-50 p-5 text-violet-950 dark:border-violet-700 dark:bg-violet-950 dark:text-violet-50" aria-labelledby="sim-title" data-testid="simulate-bank">
      <h2 id="sim-title" className="font-bold">Test dispute</h2>
      <p className="mt-1 text-sm">There&apos;s no real bank here, so you decide what it does next. No money moves.</p>
      <div className="mt-3 flex flex-wrap gap-2">{c.can.simulate.map((w) => <button key={w} type="button" className={quietBtn} disabled={busy} onClick={() => run(w)}>{BANK[w]}</button>)}</div>
      {error && <div className="mt-3" role="alert"><FormMessage ok={false}>{error}</FormMessage></div>}
    </section>
  );
}

AdminChargebackPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminChargebackPage;
