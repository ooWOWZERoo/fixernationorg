import Head from "next/head";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { KpiCard } from "@/components/admin/insights/KpiCard";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import type { KpiDef } from "@/lib/analytics/labels";
import type { Kpi, Metric } from "@/lib/analytics/reports";
import type { ContentRow, EngagementReport, GroupRow, WeekPoint } from "@/lib/analytics/engagement";

const n = (v: number) => v.toLocaleString("en-US");
const pct = (v: number | null) => (v === null ? "Not available" : v.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 }));

const DEFS: Record<"eligible" | "engaged" | "rate" | "notEngaged", KpiDef> = {
  eligible: { key: "eligible", label: "Eligible members", format: "count", better: "up", description: "People with an active or trialing membership on the last day of the period, from Stripe, a gift code or a manual grant." },
  engaged: { key: "engaged", label: "Engaged members", format: "count", better: "up", description: "Eligible members who did at least one counted action in the period: a check-in, a challenge step or pathway stage, a completed plan action, a post or comment, an event registration, or a saved favorite." },
  rate: { key: "rate", label: "Member Engagement Rate", format: "percent", better: "up", description: "Engaged members divided by eligible members." },
  notEngaged: { key: "notEngaged", label: "No counted activity", format: "count", better: "down", description: "Eligible members who did none of the counted actions in the period." },
};

function kpi(cur: Metric, prev: Metric | null): Kpi {
  const both = prev && cur.value !== null && prev.value !== null;
  const abs = both ? (cur.value as number) - (prev!.value as number) : null;
  const pctChange = both && (prev!.value as number) !== 0 ? (abs! / (prev!.value as number)) * 100 : null;
  return { current: cur, previous: prev, changeAbs: abs, changePct: pctChange };
}

function RateChart({ points }: { points: WeekPoint[] }) {
  const W = 720;
  const H = 200;
  const pad = { l: 44, r: 12, t: 12, b: 28 };
  const count = Math.max(points.length, 1);
  const x = (i: number) => pad.l + (count === 1 ? (W - pad.l - pad.r) / 2 : (i / (count - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v) * (H - pad.t - pad.b);
  let d = "";
  let pen = false;
  points.forEach((p, i) => {
    if (p.rate === null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(p.rate).toFixed(1)} `;
    pen = true;
  });
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Member Engagement Rate for each week of the period. The numbers are in the table below.">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="stroke-navy/10 dark:stroke-slate-600" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="fill-ink-soft text-[10px] dark:fill-slate-300">{Math.round(t * 100)}%</text>
          </g>
        ))}
        <path d={d.trim()} fill="none" strokeWidth={2.5} className="stroke-navy dark:stroke-sky-300" />
        {points.map((p, i) => p.rate !== null && <circle key={p.from} cx={x(i)} cy={y(p.rate)} r={3.5} className="fill-navy dark:fill-sky-300" />)}
      </svg>
      <details className="mt-2 text-xs text-ink-soft dark:text-slate-300">
        <summary className="cursor-pointer font-bold text-navy dark:text-sky-200">Show the numbers</summary>
        <table className="mt-2 w-full text-left">
          <thead><tr><th className="py-1 pr-3">Week starting</th><th className="pr-3 text-right">Eligible</th><th className="pr-3 text-right">Engaged</th><th className="text-right">Rate</th></tr></thead>
          <tbody>{points.map((p) => <tr key={p.from}><td className="py-1 pr-3">{p.from}</td><td className="pr-3 text-right">{n(p.eligible)}</td><td className="pr-3 text-right">{n(p.engaged)}</td><td className="text-right">{pct(p.rate)}</td></tr>)}</tbody>
        </table>
      </details>
    </div>
  );
}

const groupColumns: Column<GroupRow>[] = [
  { key: "label", label: "Counted action", render: (r) => <span className="font-semibold">{r.label}</span> },
  { key: "members", label: "Members who did it", align: "right", render: (r) => n(r.members) },
  { key: "actions", label: "Times done", align: "right", render: (r) => n(r.actions) },
];

const contentColumns: Column<ContentRow>[] = [
  { key: "route", label: "Section", render: (r) => r.route },
  { key: "slug", label: "Content", render: (r) => <span className="font-semibold">{r.slug}</span> },
  { key: "views", label: "Views", align: "right", render: (r) => n(r.views) },
  { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
];

const monthName = (ymd: string) => new Date(`${ymd.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const EngagementPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<EngagementReport>("engagement");
  return (
    <>
      <Head><title>Member Engagement | Fixer Nation Insights</title></Head>
      <ReportFrame<EngagementReport>
        title="Member Engagement"
        intro="How many members are using the platform, which actions they take, and whether new members stay."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        show={{ compare: true, filters: false }}
        notes={(r) => r.notes}
      >
        {(r) => {
          const comparing = r.compareRange !== null;
          return (
            <div className="space-y-6">
              {r.empty && (
                <div role="status" className="rounded-xl border border-amber/40 bg-amber/10 p-5 text-sm text-navy dark:text-white">
                  <p className="font-semibold">No members were eligible in this period.</p>
                  <p className="mt-1">There were no active or trialing memberships on the last day, so a rate cannot be worked out. That is not the same as 0% engaged.</p>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {(["eligible", "engaged", "rate", "notEngaged"] as const).map((k) => (
                  <KpiCard key={k} def={DEFS[k]} kpi={kpi(r.current[k], r.previous ? r.previous[k] : null)} comparing={comparing} hint="No eligible members in this period." />
                ))}
              </div>

              <Panel title="Rate by week" description="Each point is one seven-day stretch counted from the first day of the period. A gap means nobody was eligible that week." action={<a href={exportHref("weekly")} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download CSV</a>}>
                <RateChart points={r.weekly} />
              </Panel>

              <DataTable<GroupRow>
                title="What members did" description="Among eligible members, who did each kind of counted action in the period. A member can appear on several lines."
                columns={groupColumns} rows={r.groups} rowKey={(row) => row.group} exportHref={exportHref("groups")} empty="No counted actions in this period." searchable={false}
              />

              <Panel title="Do new members stay?" description="Members grouped by the month their membership started, and the share who did at least one counted action in each month since. The month still in progress is marked and will rise." action={<a href={exportHref("cohorts")} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Download CSV</a>}>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[34rem] text-left text-sm">
                    <caption className="sr-only">Share of each starting month&apos;s members who were active in each later month</caption>
                    <thead>
                      <tr className="text-xs uppercase tracking-wide text-ink-soft dark:text-slate-300">
                        <th scope="col" className="py-2 pr-3">Started</th>
                        <th scope="col" className="pr-3 text-right">Members</th>
                        {r.cohortMonths.map((m) => <th key={m} scope="col" className="px-2 text-right">{monthName(m)}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {r.cohorts.map((c, idx) => (
                        <tr key={c.month} className="border-t border-navy/10 dark:border-slate-700">
                          <th scope="row" className="py-2 pr-3 font-semibold text-navy dark:text-white">{monthName(c.month)}</th>
                          <td className="pr-3 text-right">{n(c.size)}{c.lowSample && <span className="ml-1 text-xs text-ink-soft dark:text-slate-300" title="Fewer than 10 members, so one person moves the percentage a lot">(small)</span>}</td>
                          {r.cohortMonths.map((m, col) => {
                            const cell = col < idx ? undefined : c.cells[col - idx];
                            if (cell === undefined) return <td key={m} className="px-2 text-right text-ink-soft dark:text-slate-400" aria-label="Before this group started">–</td>;
                            if (cell === null) return <td key={m} className="px-2 text-right text-ink-soft dark:text-slate-300">Not available</td>;
                            return (
                              <td key={m} className="px-2 text-right font-semibold text-navy dark:text-white" style={{ background: `rgba(30, 64, 128, ${(cell.rate * 0.35).toFixed(2)})` }}>
                                {pct(cell.rate)}{cell.partial && <span className="ml-1 text-xs font-normal" title="This month is not over yet">*</span>}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-ink-soft dark:text-slate-300">* The month is still in progress. A dash means the month came before that group started.</p>
              </Panel>

              <Panel title="Content" description="Page views of Morning Boost, blog, resources, events, pathways and challenges, from visits where people allowed analytics. Favorites are counted from the records.">
                <p className="mb-3 text-sm text-navy dark:text-white">
                  Favorites saved in this period: <strong>{n(r.favorites.morningBoost)}</strong> Morning Boost and <strong>{n(r.favorites.blog)}</strong> blog.
                </p>
                {r.content ? (
                  <DataTable<ContentRow>
                    title="Most viewed content" columns={contentColumns} rows={r.content} rowKey={(row, i) => `${row.route}-${row.slug}-${i}`}
                    exportHref={exportHref("content")} empty="No content pages were viewed in this period."
                  />
                ) : (
                  <p className="text-sm text-ink-soft dark:text-slate-300">{r.contentNote ?? "Not available for this period."}</p>
                )}
              </Panel>
            </div>
          );
        }}
      </ReportFrame>
    </>
  );
};

EngagementPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default EngagementPage;
