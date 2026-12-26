import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { CameBack, CaseDecisions } from "@/components/admin/market/CaseDecisions";
import { ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, apiRequest, cardCls, fmtCents, fmtDateTime, inputCls, labelCls, quietBtn, tdCls, thCls, useApi } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { AdminCase } from "@/lib/market/case-admin-views";
import { NOTE } from "@/lib/market/case-decision-core";
import { KIND_TEXT, RETURN_SHIPPING_TEXT, caseStatusText, proposalText } from "@/lib/market/case-text";
import { ACCOUNT_TEXT, HOLD_TEXT, adminOrderPath, journalText, partStatusText } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const linkCls = "font-semibold text-navy underline underline-offset-2 dark:text-sky-200";

const AdminCasePage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const id = typeof router.query.id === "string" ? router.query.id : null;
  const url = id && "/api/admin/market/cases/" + encodeURIComponent(id);
  const { state, reload } = useApi<{ case: AdminCase }>(url);
  const c = state.status === "ready" ? state.data.case : null;
  return (
    <div>
      <Head><title>Buyer case | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/cases" title="Buyer case" intro="What both sides said, what the money looks like, and what we decide." />
      {state.status === "loading" && <p className={mutedCls}>Loading...</p>}
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {c && url && (
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
          <CameBack c={c} />
          <div className="space-y-6">
            <Summary c={c} />
            <CaseDecisions c={c} url={url} isSuper={isSuper} reload={reload} />
            <Messages c={c} url={url} reload={reload} />
          </div>
          <div className="space-y-6">
            <Money c={c} />
            <OrderFacts c={c} />
            <History c={c} />
          </div>
          <div className="xl:col-span-2"><LedgerRows c={c} /></div>
        </div>
      )}
    </div>
  );
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex justify-between gap-4 py-1.5 text-sm"><dt className="text-slate-500 dark:text-slate-300">{label}</dt><dd className="min-w-0 break-words text-right font-semibold tabular-nums text-slate-800 dark:text-slate-100">{children}</dd></div>;
}

function Summary({ c }: { c: AdminCase }) {
  const s = caseStatusText("ADMIN", c.status);
  return (
    <section className={cardCls} aria-labelledby="case-title" data-testid="admin-case-summary">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2"><StatusChip tone={s.tone}>{s.text}</StatusChip>{c.overdue && <StatusChip tone="action">Answer overdue</StatusChip>}{c.simulated && <SimulatedBadge />}</p>
          <h2 id="case-title" className={`${h2Cls} mt-2`}>{c.quantity} x {c.line.title}</h2>
          <p className={`${mutedCls} mt-1`}>{KIND_TEXT[c.kind].label}. Opened {fmtDateTime(c.createdAt)} by {c.buyer.name ? c.buyer.name + ", " : ""}{c.buyer.email}.</p>
          {c.sellerDueAt && <p className={`${mutedCls} mt-1`}>The seller has until {fmtDateTime(c.sellerDueAt)} to answer.</p>}
        </div>
        <div className="text-right"><p className="font-display text-3xl tabular-nums text-slate-900 dark:text-white">{fmtCents(c.requestedCents)}</p><p className={mutedCls}>asked for, before tax</p></div>
      </div>
      <h3 className="mt-5 text-sm font-bold text-slate-700 dark:text-slate-200">What the buyer says</h3>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200">{c.buyerStatement}</p>
      {c.proposedOutcome && <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-sm font-semibold text-slate-800 dark:bg-slate-900 dark:text-slate-100" data-testid="admin-proposal">{proposalText(c.proposedOutcome, c.proposedCents)}</p>}
      {c.returns && <p className={`${mutedCls} mt-3`}>{RETURN_SHIPPING_TEXT[c.returns.shippingPayer]}</p>}
    </section>
  );
}

function Messages({ c, url, reload }: { c: AdminCase; url: string; reload: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/notes", { method: "POST", body: { body: text } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setText("");
    reload();
  }

  const author = (m: AdminCase["messages"][number]) => (m.role === "BUYER" ? "The buyer" : m.role === "SELLER" ? c.shop : m.author ?? "Fixer Nation");
  return (
    <section className={cardCls} aria-labelledby="messages-title" data-testid="admin-case-messages">
      <h2 id="messages-title" className={h2Cls}>Messages and notes</h2>
      <ol className="mt-3 space-y-3 text-sm">
        {c.messages.map((m) => m.role === "SYSTEM" ? <li key={m.id} className={mutedCls}>{m.body} {fmtDateTime(m.createdAt)}</li> : (
          <li key={m.id} className={"rounded-lg border px-4 py-3 " + (m.adminOnly ? "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-50" : "border-slate-200 text-slate-700 dark:border-slate-600 dark:text-slate-200")}>
            <p className="text-xs"><span className="font-bold">{author(m)}</span>, {fmtDateTime(m.createdAt)}{m.adminOnly && ". Only admins can read this."}</p>
            <p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p>
          </li>
        ))}
      </ol>
      <form onSubmit={add} className="mt-5">
        <label className="block"><span className={labelCls}>Add a note for other admins</span>
          <textarea className={`${inputCls} dark:bg-slate-900`} rows={3} maxLength={NOTE.max} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} data-testid="admin-note" />
        </label>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-300">The buyer and the seller never see notes. They can&apos;t be edited or deleted.</p>
        <button type="submit" className={`${quietBtn} mt-2`} disabled={busy || text.trim() === ""}>{busy ? "Saving..." : "Add note"}</button>
        {error && <div className="mt-2" role="alert"><FormMessage ok={false}>{error}</FormMessage></div>}
      </form>
    </section>
  );
}

function Money({ c }: { c: AdminCase }) {
  const { money: m } = c;
  return (
    <section className={cardCls} aria-labelledby="money-title" data-testid="case-money">
      <h2 id="money-title" className={h2Cls}>The seller&apos;s money on this order</h2>
      <dl className="mt-2 divide-y divide-slate-100 dark:divide-slate-700">
        <Fact label="In their reserve">{fmtCents(m.reserveCents)}</Fact>
        <Fact label={m.owedCents < 0 ? "They owe us" : "Not sent yet"}>{fmtCents(Math.abs(m.owedCents))}</Fact>
        {m.pendingCents > 0 && <Fact label="Being sent now">{fmtCents(m.pendingCents)}</Fact>}
        <Fact label="Already sent">{fmtCents(m.sentCents)}</Fact>
      </dl>
      {m.holds.length > 0 && <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">{m.holds.map((h) => <StatusChip key={h.id} tone="action">{h.thisCase ? "On hold for this case" : HOLD_TEXT[h.reason]}</StatusChip>)}</p>}
    </section>
  );
}

function OrderFacts({ c }: { c: AdminCase }) {
  const { part: p } = c;
  return (
    <section className={cardCls} aria-labelledby="order-title" data-testid="case-order">
      <h2 id="order-title" className={h2Cls}>The order</h2>
      <dl className="mt-2 divide-y divide-slate-100 dark:divide-slate-700">
        <Fact label="Paid for this item">{fmtCents(c.line.paidCents)}{c.line.quantity > 1 && " for " + c.line.quantity}</Fact>
        {c.line.refundedCents > 0 && <Fact label="Refunded so far">{fmtCents(c.line.refundedCents)}</Fact>}
        <Fact label="Status">{partStatusText(p.status).text}</Fact>
        <Fact label="Tracking">{p.trackingNumber ? <span className="break-all">{p.carrier} {p.trackingNumber}</span> : "None"}</Fact>
        {p.shippedAt && <Fact label="Shipped">{fmtDateTime(p.shippedAt)}</Fact>}
        {p.deliveredAt && <Fact label="Delivered">{fmtDateTime(p.deliveredAt)}</Fact>}
        {c.returnTracking && <Fact label="Return tracking"><span className="break-all">{c.returnCarrier} {c.returnTracking}</span></Fact>}
        {c.returnReceivedAt && <Fact label="Return received">{fmtDateTime(c.returnReceivedAt)}</Fact>}
      </dl>
      <p className="mt-3 text-sm"><Link href={adminOrderPath(c.orderId)} className={linkCls}>See the whole order</Link></p>
    </section>
  );
}

function History({ c }: { c: AdminCase }) {
  const { history: h } = c;
  return (
    <section className={cardCls} aria-labelledby="history-title" data-testid="case-history">
      <h2 id="history-title" className={h2Cls}>{c.shop}</h2>
      <dl className="mt-2 divide-y divide-slate-100 dark:divide-slate-700">
        <Fact label="Paid orders">{h.orders}</Fact>
        <Fact label="Other cases">{h.cases}</Fact>
        <Fact label="Still open">{h.open}</Fact>
        <Fact label="Ended in a refund">{h.refunded}</Fact>
        <Fact label="Decided without a refund">{h.declined}</Fact>
      </dl>
      <p className="mt-3 text-sm"><Link href={"/admin/market/sellers/" + c.sellerId} className={linkCls}>See the seller</Link></p>
    </section>
  );
}

function LedgerRows({ c }: { c: AdminCase }) {
  return (
    <section className={cardCls} aria-labelledby="ledger-title" data-testid="case-ledger">
      <h2 id="ledger-title" className={h2Cls}>Ledger entries for this part of the order</h2>
      {c.ledger.length === 0 ? <p className={`${mutedCls} mt-2`}>There are none.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <caption className="sr-only">Ledger entries, oldest first</caption>
            <thead className="bg-slate-50 dark:bg-slate-900"><tr><th scope="col" className={thCls}>When</th><th scope="col" className={thCls}>What</th><th scope="col" className={thCls}>Account</th><th scope="col" className={`${thCls} text-right`}>Amount</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {c.ledger.map((e) => <tr key={e.id}><td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(e.createdAt)}</td><td className={tdCls}>{journalText(e.journalId)}</td><td className={tdCls}>{ACCOUNT_TEXT[e.account] ?? e.account}</td><td className={`${tdCls} whitespace-nowrap text-right tabular-nums`}>{fmtCents(e.amountCents)}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
      <p className={`${mutedCls} mt-3`}>A minus sign on &quot;Owed to sellers&quot; means we owe the seller more.</p>
    </section>
  );
}

AdminCasePage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminCasePage;
