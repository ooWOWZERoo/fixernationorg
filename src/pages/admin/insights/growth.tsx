import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import type { Finding } from "@/lib/analytics/growth-insights";
import type { GrowthReport } from "@/lib/analytics/growth-report";

const TONE = {
  good: { label: "Good news", box: "border-green-300 bg-green-50 dark:border-green-800 dark:bg-green-950", icon: "▲" },
  watch: { label: "Worth a look", box: "border-amber/50 bg-amber/10", icon: "●" },
  info: { label: "For your information", box: "border-navy/10 bg-white dark:border-slate-700 dark:bg-slate-800", icon: "○" },
} as const;

function FindingCard({ f }: { f: Finding }) {
  const tone = TONE[f.tone];
  return (
    <li className={`rounded-xl border p-5 ${tone.box}`}>
      <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">
        <span aria-hidden="true">{tone.icon} </span>{tone.label} · {f.kind === "data" ? "About the data" : "What the numbers show"}
      </p>
      <h3 className="mt-1 font-display text-xl font-normal text-navy dark:text-white">{f.title}</h3>
      <p className="mt-2 text-sm text-navy dark:text-slate-100">{f.detail}</p>
      {f.evidence.length > 0 && (
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          {f.evidence.map((e) => (
            <div key={e.label} className="flex justify-between gap-3 border-b border-navy/10 py-1 dark:border-slate-600">
              <dt className="text-ink-soft dark:text-slate-300">{e.label}</dt>
              <dd className="font-semibold text-navy dark:text-white">{e.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {f.hypotheses.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-bold text-navy dark:text-sky-200">Possible reasons to check (not confirmed)</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-navy dark:text-slate-100">{f.hypotheses.map((h) => <li key={h}>{h}</li>)}</ul>
        </details>
      )}
      <p className="mt-3 text-xs text-ink-soft dark:text-slate-300">
        {f.period}{f.sample !== null ? ` · based on ${f.sample.toLocaleString("en-US")}` : ""}
        {f.link && <> · <Link href={f.link.href} className="font-bold text-navy underline dark:text-sky-200">{f.link.label}</Link></>}
      </p>
    </li>
  );
}

const GrowthPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query } = useReport<GrowthReport>("growth");
  return (
    <>
      <Head><title>Growth Insights | Fixer Nation Insights</title></Head>
      <ReportFrame<GrowthReport>
        title="Growth Insights"
        intro="What stands out in the numbers this period, with the evidence behind each point. Written by fixed rules from the other Insights pages."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        show={{ compare: true, filters: false }}
        notes={(r) => r.notes}
      >
        {(r) => (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {r.headline.map((h) => (
                <div key={h.label} className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800">
                  <p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">{h.label}</p>
                  <p className="mt-2 font-display text-3xl text-navy dark:text-white">{h.value}</p>
                  {h.change && <p className="mt-1 text-xs text-ink-soft dark:text-slate-300">{h.change}</p>}
                </div>
              ))}
            </div>

            {r.findings.length === 0 ? (
              <Panel title="Nothing stands out">
                <p className="text-sm text-navy dark:text-white">Either the numbers held steady, or too few people stand behind them to say more. The rules stay quiet rather than guess. Try a longer period.</p>
              </Panel>
            ) : (
              <ul className="space-y-4">{r.findings.map((f) => <FindingCard key={f.id} f={f} />)}</ul>
            )}

            <Panel title="The limits these rules use" description="These are the only judgment calls. A rule that does not meet its limit says nothing.">
              <ul className="grid gap-x-8 gap-y-1 text-sm text-navy dark:text-white sm:grid-cols-2">
                <li>Visitors to compare traffic: at least {r.thresholds.minVisitors}</li>
                <li>Change in visitors worth mentioning: {r.thresholds.changePct}% or more</li>
                <li>People to describe a funnel: at least {r.thresholds.minFunnelStart}</li>
                <li>Visitors for a channel to be compared: at least {r.thresholds.minChannelVisitors}</li>
                <li>Move in engagement worth mentioning: {r.thresholds.engagementPoints} points</li>
                <li>Members for a group&apos;s percentages: at least {r.thresholds.minMembers}</li>
                <li>Records before judging how many can be traced: at least {r.thresholds.minRecords}</li>
                <li>Share of records traced to a visit before it is flagged: under {Math.round(r.thresholds.lowTrackedShare * 100)}%</li>
              </ul>
            </Panel>
          </div>
        )}
      </ReportFrame>
    </>
  );
};

GrowthPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default GrowthPage;
