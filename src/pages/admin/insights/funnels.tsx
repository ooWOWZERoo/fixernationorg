import Head from "next/head";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import { formatValue, labelFor } from "@/lib/analytics/labels";
import type { ChannelRow, FunnelResult, FunnelsReport } from "@/lib/analytics/funnel-queries";
import type { StepResult } from "@/lib/analytics/funnels";

const n = (v: number | null) => (v === null ? "Not available" : v.toLocaleString("en-US"));
const pct = (v: number | null) => (v === null ? "Not available" : v.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 }));
const usd = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

function StepRow({ step, first, comparing, unit }: { step: StepResult; first: number | null; comparing: boolean; unit: string }) {
  const value = step.count.value;
  const width = value === null || !first ? 0 : Math.max(2, Math.round((value / first) * 100));
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-bold text-navy dark:text-white">{step.label}</p>
        <p className="text-sm text-navy dark:text-white">
          <span className="font-display text-2xl">{n(value)}</span>
          {value !== null && <span className="ml-1 text-xs text-ink-soft dark:text-slate-300">{unit}</span>}
        </p>
      </div>
      <div className="mt-2 h-3 w-full rounded-full bg-cream-panel dark:bg-slate-700" role="img" aria-label={value === null ? `${step.label}: not available` : `${step.label}: ${n(value)} ${unit}`}>
        <div className="h-3 rounded-full bg-navy dark:bg-sky-300" style={{ width: `${width}%` }} />
      </div>
      <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">{step.description}</p>
      <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs text-navy dark:text-slate-100">
        {step.rateFromPrevious !== null && <div><dt className="inline text-ink-soft dark:text-slate-300">From the step before: </dt><dd className="inline font-semibold">{pct(step.rateFromPrevious)}</dd></div>}
        {step.rateFromStart !== null && step.rateFromPrevious !== step.rateFromStart && <div><dt className="inline text-ink-soft dark:text-slate-300">From the first step: </dt><dd className="inline font-semibold">{pct(step.rateFromStart)}</dd></div>}
        {step.lost !== null && <div><dt className="inline text-ink-soft dark:text-slate-300">Lost here: </dt><dd className="inline font-semibold">{n(step.lost)}</dd></div>}
        {comparing && step.previous && <div><dt className="inline text-ink-soft dark:text-slate-300">Comparison period: </dt><dd className="inline font-semibold">{n(step.previous.value)}</dd></div>}
        {step.sourceTotal !== null && (
          <div>
            <dt className="inline text-ink-soft dark:text-slate-300">{step.sourceLabel} on record: </dt>
            <dd className="inline font-semibold">{n(step.sourceTotal)}</dd>
            {step.trackedTotal !== null && <span className="text-ink-soft dark:text-slate-300"> ({n(step.trackedTotal)} linked to a tracked visit)</span>}
          </div>
        )}
      </dl>
      {step.note && <p className="mt-1 text-xs font-semibold text-amber-900 dark:text-amber-200">{step.note}</p>}
    </li>
  );
}

const channelColumns: Column<ChannelRow>[] = [
  { key: "channel", label: "Channel of first visit", value: (r) => labelFor("channel", r.channel), render: (r) => <span className="font-semibold">{labelFor("channel", r.channel)}</span> },
  { key: "entered", label: "Visitors", align: "right", render: (r) => n(r.entered) },
  { key: "completed", label: "Finished", align: "right", render: (r) => n(r.completed) },
  { key: "rate", label: "Finished (%)", align: "right", value: (r) => (r.entered ? r.completed / r.entered : null), render: (r) => (r.entered ? pct(r.completed / r.entered) : "Not available") },
];

function Funnel({ f, comparing, exportHref }: { f: FunnelResult; comparing: boolean; exportHref: (t: string) => string }) {
  const first = f.steps[0]?.count.value ?? null;
  const unit = f.unit === "members" ? "accounts" : "visitors";
  return (
    <Panel
      title={f.label}
      description={f.description}
      action={
        <div className="text-right">
          <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Overall</p>
          <p className="font-display text-3xl text-navy dark:text-white">{formatValue(f.overall.value, "percent")}</p>
          {comparing && f.previousOverall && f.previousOverall.value !== null && <p className="text-xs text-ink-soft dark:text-slate-300">was {formatValue(f.previousOverall.value, "percent")}</p>}
        </div>
      }
    >
      {f.lowSample && (
        <p role="note" className="mb-3 rounded-lg border border-amber/40 bg-amber/10 p-3 text-xs text-navy dark:text-white">
          Fewer than 30 {unit} started this funnel, so the percentages move a lot with one or two people. Treat them as a rough guide.
        </p>
      )}
      <ol className="divide-y divide-navy/10 dark:divide-slate-700">
        {f.steps.map((s) => <StepRow key={s.key} step={s} first={first} comparing={comparing} unit={unit} />)}
      </ol>
      {f.revenueCents !== null && (
        <p className="mt-3 text-sm text-navy dark:text-white">
          <span className="font-bold">First-payment revenue from these visitors:</span> {usd(f.revenueCents)}
          {f.otherCurrencyPayments > 0 && <span className="text-xs text-ink-soft dark:text-slate-300"> ({f.otherCurrencyPayments} payment{f.otherCurrencyPayments === 1 ? "" : "s"} in another currency are not added in)</span>}
        </p>
      )}
      {f.byChannel && f.byChannel.length > 0 && (
        <div className="mt-5">
          <DataTable<ChannelRow>
            title="By channel of first visit" description="The channel of each visitor's first visit in these dates, and how many of them finished."
            columns={channelColumns} rows={f.byChannel} rowKey={(r, i) => `${f.key}-${r.channel}-${i}`} exportHref={exportHref("channels")}
            empty="No visitors in this period." searchable={false} pageSize={10}
          />
        </div>
      )}
    </Panel>
  );
}

const FunnelsPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<FunnelsReport>("funnels");
  return (
    <>
      <Head><title>Funnels | Fixer Nation Insights</title></Head>
      <ReportFrame<FunnelsReport>
        title="Funnels"
        intro="Where people drop off between a first visit and becoming a member, a customer, an applicant or an event guest."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => {
          const comparing = r.compareRange !== null;
          return (
            <div className="space-y-6">
              <Panel title="How to read this page" action={<a href={exportHref("steps")} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download all steps (CSV)</a>}>
                <ul className="space-y-2 text-sm text-navy dark:text-white">
                  <li><strong>Each funnel counts visitors, in order.</strong> Someone counts at a step only if they also did every step before it, inside the selected dates. Visitors are browsers, so one person on two devices counts twice.</li>
                  <li><strong>Page steps show interest.</strong> Account, membership, application and registration steps are recorded by the server when the real record is created, so they cannot be faked from a browser.</li>
                  <li><strong>Only visitors who allowed analytics can be followed.</strong> Beside each result step you will see how many real records exist for the dates, and how many of them are linked to a tracked visit. The gap is the people we could not follow.</li>
                  <li><strong>Member activation</strong> is counted only from member records, so it includes everyone, and it ignores filters.</li>
                </ul>
              </Panel>
              {r.funnels.map((f) => <Funnel key={f.key} f={f} comparing={comparing} exportHref={exportHref} />)}
            </div>
          );
        }}
      </ReportFrame>
    </>
  );
};

FunnelsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default FunnelsPage;
