import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { ReleaseHold } from "@/components/admin/market/HoldControls";
import {
  ConfirmDialog, EmptyState, ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, SkeletonRows, SuperAdminNote, apiRequest, cardCls, fmtCents, fmtDate, fmtDateTime, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { HOLD_TEXT, PAYOUT_WAIT_TEXT, adminOrderPath, partResultText, sweepText } from "@/lib/market/order-text";
import type { PartResult, SweepReport } from "@/lib/market/payout";
import type { PayoutConsole } from "@/lib/market/payout-views";
import type { NextPageWithLayout } from "@/types/next";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const tableCls = "w-full min-w-[44rem] text-sm";
const numCls = `${tdCls} whitespace-nowrap text-right tabular-nums`;
const linkCls = "font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200";

const PayoutsPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const { state, reload } = useApi<PayoutConsole>("/api/admin/market/payouts");
  const data = state.status === "ready" ? state.data : null;
  return (
    <div>
      <Head><title>Marketplace payouts | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/payouts" title="Payouts" intro="Sellers are paid once a week for orders whose wait is over. This keeps running when the marketplace is off, so nobody waits for money they've earned." />
      <SuperAdminNote isSuper={isSuper} what="run payouts or release holds" />
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "loading" && <table className="w-full"><tbody><SkeletonRows rows={4} cols={4} /></tbody></table>}
      {data && (
        <div className="space-y-6">
          <Hero data={data} isSuper={isSuper} reload={reload} />
          {data.failed.length > 0 && <Failed data={data} isSuper={isSuper} reload={reload} />}
          <Due data={data} />
          <Holds data={data} isSuper={isSuper} reload={reload} />
          <Debts data={data} />
        </div>
      )}
    </div>
  );
};

function Hero({ data, isSuper, reload }: { data: PayoutConsole; isSuper: boolean; reload: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const { schedule: s } = data;

  async function run() {
    setBusy(true);
    const r = await apiRequest<{ sweep: SweepReport }>("/api/admin/market/payouts/run", { method: "POST", body: {} });
    setResult(r.ok ? { ok: r.data.sweep.failed === 0, text: sweepText(r.data.sweep) } : { ok: false, text: r.error });
    setBusy(false);
    setAsking(false);
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="ready-title" data-testid="payout-status">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="ready-title" className={mutedCls}>Ready to send</h2>
          <p className="font-display text-5xl tabular-nums text-slate-900 dark:text-white" data-testid="ready-amount">{fmtCents(data.readyCents)}</p>
          <p className={`${mutedCls} mt-1`}>
            {data.readyCount === 0 ? "No seller has money ready right now." : (data.moreDue ? "At least " : "") + data.readyCount + (data.readyCount === 1 ? " order is ready" : " orders are ready") + ", before anything a seller owes us."}
          </p>
        </div>
        {isSuper && <button type="button" className={primaryBtn} onClick={() => setAsking(true)} disabled={busy}>{busy ? "Paying..." : "Run now"}</button>}
      </div>
      <dl className="mt-4 grid gap-3 border-t border-slate-100 pt-4 text-sm dark:border-slate-700 sm:grid-cols-3">
        <div>
          <dt className={mutedCls}>Last payouts</dt>
          <dd className="font-semibold text-slate-800 dark:text-slate-100" data-testid="last-sweep">{s.lastSweepAt ? fmtDateTime(s.lastSweepAt) : "Not run yet"}</dd>
        </div>
        <div>
          <dt className={mutedCls}>Next payouts</dt>
          <dd className="font-semibold text-slate-800 dark:text-slate-100">{s.problem ?? (s.due ? "With the next daily run" : new Date(s.next!).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }))}</dd>
        </div>
        <div>
          <dt className={mutedCls}>Waiting for card fee</dt>
          <dd className="font-semibold text-slate-800 dark:text-slate-100" data-testid="fee-pending-count">{data.feePendingCount === 0 ? "None" : (data.moreDue ? "At least " : "") + data.feePendingCount + (data.feePendingCount === 1 ? " order" : " orders")}</dd>
          {data.feePendingCount > 0 && <dd className={`${mutedCls} mt-1`}>If Stripe hasn&apos;t reported the fee by payout day, the order waits for the next one.</dd>}
        </div>
      </dl>
      {data.unfinished > 0 && <p className={`${mutedCls} mt-3`}>{data.unfinished === 1 ? "One transfer is" : data.unfinished + " transfers are"} waiting for a clear answer from Stripe. The daily run checks again.</p>}
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      <ConfirmDialog open={asking} title="Pay sellers now?" confirmLabel="Pay now" busy={busy} onConfirm={run} onCancel={() => setAsking(false)}>
        <p>This sends {data.moreDue && "at least "}{fmtCents(data.readyCents)} for {data.readyCount === 1 ? "one order" : data.readyCount + " orders"}, less anything a seller owes us. It doesn&apos;t wait for the weekly payout day.</p>
        <p>Shipped orders that have waited long enough are marked as delivered first.</p>
      </ConfirmDialog>
    </section>
  );
}

function Failed({ data, isSuper, reload }: { data: PayoutConsole; isSuper: boolean; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function retry(subOrderId: string) {
    setBusy(subOrderId);
    const r = await apiRequest<{ part: PartResult }>("/api/admin/market/payouts/run", { method: "POST", body: { subOrderId } });
    setResult(r.ok ? partResultText(r.data.part) : { ok: false, text: r.error });
    setBusy(null);
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="failed-title" data-testid="failed-transfers">
      <h2 id="failed-title" className={h2Cls}>Payouts that didn&apos;t go through</h2>
      <p className={`${mutedCls} mt-1`}>The seller hasn&apos;t had this money. Each one is tried again with the next payouts.</p>
      <div className="mt-3 overflow-x-auto">
        <table className={tableCls}>
          <caption className="sr-only">Failed payouts</caption>
          <thead className="bg-slate-50 dark:bg-slate-900"><tr>
            <th scope="col" className={thCls}>Seller</th><th scope="col" className={thCls}>What went wrong</th><th scope="col" className={thCls}>When</th><th scope="col" className={`${thCls} text-right`}>Amount</th><th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {data.failed.map((f) => (
              <tr key={f.id}>
                <td className={tdCls}><Link href={adminOrderPath(f.orderId)} className={linkCls}>{f.shop}</Link> {f.simulated && <SimulatedBadge />}</td>
                <td className={tdCls}><StatusChip tone="action">Failed</StatusChip> <span className="text-slate-600 dark:text-slate-300">{f.failure}</span></td>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(f.updatedAt)}</td>
                <td className={numCls}>{fmtCents(f.amountCents)}</td>
                <td className={tdCls}>{isSuper && <button type="button" className={quietBtn} disabled={busy !== null} onClick={() => retry(f.subOrderId)} aria-label={"Retry the payout to " + f.shop}>{busy === f.subOrderId ? "Trying..." : "Retry"}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
    </section>
  );
}

function Due({ data }: { data: PayoutConsole }) {
  return (
    <section className={cardCls} aria-labelledby="due-title" data-testid="due-payouts">
      <h2 id="due-title" className={h2Cls}>Orders whose wait is over</h2>
      {data.due.length === 0 ? <div className="mt-3"><EmptyState title="Nothing is due">Orders show up here once the payout wait after delivery has passed.</EmptyState></div> : (
        <div className="mt-3 overflow-x-auto">
          <table className={tableCls}>
            <caption className="sr-only">Orders with money owed to a seller</caption>
            <thead className="bg-slate-50 dark:bg-slate-900"><tr>
              <th scope="col" className={thCls}>Seller</th><th scope="col" className={thCls}>Status</th><th scope="col" className={thCls}>Due since</th><th scope="col" className={`${thCls} text-right`}>Owed</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {data.due.map((d) => {
                const t = d.wait ? PAYOUT_WAIT_TEXT[d.wait] : { tone: "ok" as const, text: "Ready" };
                return (
                  <tr key={d.id}>
                    <td className={tdCls}><Link href={adminOrderPath(d.orderId)} className={linkCls}>{d.shop}</Link> {d.simulated && <SimulatedBadge />}</td>
                    <td className={tdCls}><StatusChip tone={t.tone}>{t.text}</StatusChip></td>
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(d.eligibleAt)}</td>
                    <td className={numCls}>{fmtCents(d.owedCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {data.moreDue && <p className={`${mutedCls} mt-2`}>Only the first {data.due.length} are shown.</p>}
        </div>
      )}
    </section>
  );
}

function Holds({ data, isSuper, reload }: { data: PayoutConsole; isSuper: boolean; reload: () => void }) {
  return (
    <section className={cardCls} aria-labelledby="holds-title" data-testid="payout-holds">
      <h2 id="holds-title" className={h2Cls}>Payout holds</h2>
      <p className={`${mutedCls} mt-1`}>To place one, open the order and choose &quot;Hold payout&quot;.</p>
      {data.holds.length === 0 ? <p className={`${mutedCls} mt-3`}>No payouts are on hold.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className={tableCls}>
            <caption className="sr-only">Active payout holds</caption>
            <thead className="bg-slate-50 dark:bg-slate-900"><tr>
              <th scope="col" className={thCls}>Seller</th><th scope="col" className={thCls}>Reason</th><th scope="col" className={thCls}>Since</th><th scope="col" className={thCls}><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {data.holds.map((h) => (
                <tr key={h.id}>
                  <td className={tdCls}><Link href={adminOrderPath(h.orderId)} className={linkCls}>{h.shop}</Link> {h.simulated && <SimulatedBadge />}</td>
                  <td className={tdCls}><StatusChip tone="action">{HOLD_TEXT[h.reason]}</StatusChip>{h.note && <span className="mt-1 block text-slate-600 dark:text-slate-300">{h.note}</span>}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>{fmtDateTime(h.placedAt)}</td>
                  <td className={tdCls}>{isSuper && <ReleaseHold hold={h} onDone={reload} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Debts({ data }: { data: PayoutConsole }) {
  return (
    <section className={cardCls} aria-labelledby="debts-title" data-testid="seller-debts">
      <h2 id="debts-title" className={h2Cls}>What sellers owe us</h2>
      <p className={`${mutedCls} mt-1`}>This comes from refunds after a payout, and from card fees Stripe keeps. We take it out of the seller&apos;s next payout.</p>
      {data.debts.length === 0 ? <p className={`${mutedCls} mt-3`}>No seller owes us anything.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className={tableCls}>
            <caption className="sr-only">Money sellers owe, by order</caption>
            <thead className="bg-slate-50 dark:bg-slate-900"><tr>
              <th scope="col" className={thCls}>Seller</th><th scope="col" className={thCls}>Order</th><th scope="col" className={`${thCls} text-right`}>Owes us</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {data.debts.map((d) => (
                <tr key={d.subOrderId}>
                  <td className={tdCls}><Link href={"/admin/market/sellers/" + d.sellerId} className={linkCls}>{d.shop}</Link> {d.simulated && <SimulatedBadge />}</td>
                  <td className={tdCls}><Link href={adminOrderPath(d.orderId)} className={`${linkCls} break-all font-mono text-xs`}>{d.orderId}</Link></td>
                  <td className={numCls}>{fmtCents(d.cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

PayoutsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default PayoutsPage;
