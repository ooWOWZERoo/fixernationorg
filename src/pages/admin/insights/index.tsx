import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { KpiCard } from "@/components/admin/insights/KpiCard";
import { LineChart } from "@/components/admin/insights/LineChart";
import { Panel, ReportFrame, Section } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import { KPI_DEFS } from "@/lib/analytics/labels";
import type { OverviewReport } from "@/lib/analytics/reports";

const TRAFFIC = ["visitors", "newVisitors", "returningVisitors", "sessions", "pageViews", "pagesPerSession", "avgSessionSeconds", "avgEngagementSeconds", "engagedRate", "bounceRate"];
const RESULTS = ["registrations", "newsletter", "newMemberships", "conversionRate"];
const METRICS = [
  { key: "sessions", label: "Visits" },
  { key: "visitors", label: "Visitors" },
  { key: "pageViews", label: "Page views" },
  { key: "engagedSessions", label: "Engaged visits" },
] as const;

const OverviewPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<OverviewReport>("overview");
  const [metric, setMetric] = useState<(typeof METRICS)[number]["key"]>("sessions");

  return (
    <>
      <Head><title>Overview | Fixer Nation Insights</title></Head>
      <ReportFrame<OverviewReport>
        title="Overview"
        intro="How many people visit, what they do, and how many become members. Compare any period with the one before it or with the same dates last year."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => {
          const comparing = r.compareRange !== null;
          const hint = r.filtersApplied ? "Not shown while a filter is on." : undefined;
          const def = (k: string) => KPI_DEFS.find((d) => d.key === k)!;
          return (
            <>
              <Section title="Traffic" id="traffic">
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                  {TRAFFIC.map((k) => <KpiCard key={k} def={def(k)} kpi={r.kpis[k as keyof typeof r.kpis]} comparing={comparing} />)}
                </div>
              </Section>

              <Section title="Over time" id="over-time">
                <Panel
                  title="Daily activity"
                  action={
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="sr-only" htmlFor="chart-metric">Chart metric</label>
                      <select id="chart-metric" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)} className="rounded-lg border border-navy/15 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900">
                        {METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                      </select>
                      <a href={exportHref("daily")} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download CSV</a>
                    </div>
                  }
                >
                  <LineChart series={r.series} compare={r.compareSeries} metric={metric} label={METRICS.find((m) => m.key === metric)!.label} />
                </Panel>
              </Section>

              <Section title="Results" id="results">
                <p className="mb-3 max-w-3xl text-xs text-ink-soft dark:text-slate-300">These come from the member, newsletter and membership records, so they match the rest of the admin. They are not split by where visitors came from yet.</p>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  {RESULTS.map((k) => <KpiCard key={k} def={def(k)} kpi={r.kpis[k as keyof typeof r.kpis]} comparing={comparing} hint={hint} />)}
                </div>
              </Section>

              <div className="mt-8 flex flex-wrap items-center gap-4 text-sm">
                <a href={exportHref("kpis")} className="rounded-lg border border-navy/15 px-3 py-2 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download these numbers (CSV)</a>
                <Link href="/admin/insights/acquisition" className="font-bold text-navy underline dark:text-sky-200">See where visitors come from</Link>
                <Link href="/admin/insights/pages" className="font-bold text-navy underline dark:text-sky-200">See which pages work</Link>
              </div>
            </>
          );
        }}
      </ReportFrame>
    </>
  );
};

OverviewPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default OverviewPage;
