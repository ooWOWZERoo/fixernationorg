import Head from "next/head";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { StateMap } from "@/components/admin/insights/StateMap";
import { useReport } from "@/components/admin/insights/useReport";
import { labelFor } from "@/lib/analytics/labels";
import type { AudienceReport, BreakdownRow, StateRow } from "@/lib/analytics/reports";
import { US_STATE_NAMES } from "@/lib/us-states";

const n = (v: number) => v.toLocaleString("en-US");

function cols(dim: string, label: string): Column<BreakdownRow>[] {
  return [
    { key: "key", label, value: (r) => labelFor(dim, r.key), render: (r) => <span className="font-semibold">{labelFor(dim, r.key)}</span> },
    { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
    { key: "sessions", label: "Visits", align: "right", render: (r) => n(r.sessions) },
    { key: "pageViews", label: "Page views", align: "right", render: (r) => n(r.pageViews) },
    { key: "engaged", label: "Engaged visits", align: "right", value: (r) => (r.sessions ? r.engagedSessions / r.sessions : null), render: (r) => (r.sessions ? `${Math.round((r.engagedSessions / r.sessions) * 100)}%` : "Not available") },
  ];
}

const METRICS = [
  { key: "visitors", label: "Visitors", noun: "visitors" },
  { key: "sessions", label: "Visits", noun: "visits" },
  { key: "activeAffiliates", label: "Active affiliates (for comparison)", noun: "active affiliates" },
] as const;

const stateCols: Column<StateRow>[] = [
  { key: "region", label: "State", value: (r) => US_STATE_NAMES[r.region] ?? r.region, render: (r) => <span className="font-semibold">{US_STATE_NAMES[r.region] ?? r.region}</span> },
  { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
  { key: "sessions", label: "Visits", align: "right", render: (r) => n(r.sessions) },
  { key: "engagedRate", label: "Engaged visits", align: "right", value: (r) => r.engagedRate, render: (r) => (r.engagedRate === null ? "Not available" : `${Math.round(r.engagedRate * 100)}%`) },
  { key: "change", label: "Visitors vs comparison", align: "right", value: (r) => r.changePct, render: (r) => (r.previousVisitors === null ? "Not available" : r.changePct === null ? `${r.visitors > 0 ? "New activity" : "No change"} (was ${n(r.previousVisitors)})` : `${r.changePct > 0 ? "▲ +" : r.changePct < 0 ? "▼ " : "– "}${r.changePct.toFixed(0)}% (was ${n(r.previousVisitors)})`) },
  { key: "activeAffiliates", label: "Active affiliates", align: "right", render: (r) => n(r.activeAffiliates) },
];

const AudiencePage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<AudienceReport>("audience");
  const [metric, setMetric] = useState<(typeof METRICS)[number]["key"]>("visitors");
  const [selected, setSelected] = useState<string | null>(null);

  const report = state.status === "ready" ? state.report : null;
  const values = useMemo(() => {
    const out: Record<string, number> = {};
    for (const s of report?.states ?? []) out[s.region] = s[metric];
    return out;
  }, [report, metric]);
  const def = METRICS.find((m) => m.key === metric)!;
  const sel = selected && report?.states ? report.states.find((s) => s.region === selected) : undefined;

  return (
    <>
      <Head><title>Audience &amp; Geography | Fixer Nation Insights</title></Head>
      <ReportFrame<AudienceReport>
        title="Audience & Geography"
        intro="Who visits and roughly where from: places, devices, browsers and languages. Locations are approximate and shown in groups, never one visitor at a time."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => (
          <div className="space-y-6">
            <Panel
              title="Visitors by state"
              description="Where visits appear to come from. This is not where members live and not where affiliates work, so the affiliate layer is only here for comparison."
              action={
                <div>
                  <label className="sr-only" htmlFor="map-metric">Map shows</label>
                  <select id="map-metric" value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)} className="rounded-lg border border-navy/15 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900">
                    {METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                  </select>
                </div>
              }
            >
              {r.states === null ? (
                <p className="text-sm text-ink-soft dark:text-slate-300">Not available for this period.</p>
              ) : (
                <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
                  <StateMap values={values} noun={def.noun} emptyReason={`none shown (no ${def.noun}, or fewer than ${r.minCell} visits)`} selected={selected} onSelect={setSelected} />
                  <div aria-live="polite">
                    {selected ? (
                      <div className="rounded-lg bg-cream-panel p-4 text-sm text-navy dark:bg-slate-700 dark:text-white">
                        <h3 className="font-display text-xl">{US_STATE_NAMES[selected] ?? selected}</h3>
                        {sel ? (
                          <dl className="mt-3 space-y-2">
                            <div><dt className="text-xs font-bold uppercase text-ink-soft dark:text-slate-300">Visitors</dt><dd>{n(sel.visitors)}</dd></div>
                            <div><dt className="text-xs font-bold uppercase text-ink-soft dark:text-slate-300">Visits</dt><dd>{n(sel.sessions)}</dd></div>
                            <div><dt className="text-xs font-bold uppercase text-ink-soft dark:text-slate-300">Engaged visits</dt><dd>{sel.engagedRate === null ? "Not available" : `${Math.round(sel.engagedRate * 100)}%`}</dd></div>
                            {sel.previousVisitors !== null && <div><dt className="text-xs font-bold uppercase text-ink-soft dark:text-slate-300">Visitors in the comparison period</dt><dd>{n(sel.previousVisitors)}</dd></div>}
                            <div><dt className="text-xs font-bold uppercase text-ink-soft dark:text-slate-300">Active affiliates</dt><dd>{n(sel.activeAffiliates)} <Link href="/admin/affiliates" className="ml-2 text-xs font-bold underline">Open Affiliates</Link></dd></div>
                          </dl>
                        ) : (
                          <p className="mt-2">Nothing is shown for this state: either no visits, or fewer than {r.minCell}, which are hidden to protect privacy.</p>
                        )}
                      </div>
                    ) : (
                      <p className="text-sm text-ink-soft dark:text-slate-300">Select a state on the map or from the list to see its numbers.</p>
                    )}
                  </div>
                </div>
              )}
            </Panel>

            <DataTable<StateRow>
              title="States" description={`States with at least ${r.minCell} visits.`} columns={stateCols} rows={r.states ?? []} rowKey={(x) => x.region}
              exportHref={exportHref("states")} empty={r.states === null ? "Not available for this period." : "No state has enough visits to show yet."}
            />

            <Panel title="States with visitors and no active affiliate" description="Places where people are visiting and no active affiliate holds a territory. This is a prompt to look closer, not a recommendation, and small samples can mislead.">
              {r.uncovered.length === 0 ? (
                <p className="text-sm text-ink-soft dark:text-slate-300">{r.states === null ? "Not available for this period." : "Every state with enough visits has at least one active affiliate, or no state has enough visits yet."}</p>
              ) : (
                <ul className="divide-y divide-navy/10 text-sm dark:divide-slate-700">
                  {r.uncovered.slice(0, 10).map((s) => (
                    <li key={s.region} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="font-semibold text-navy dark:text-white">{US_STATE_NAMES[s.region] ?? s.region}</span>
                      <span className="text-ink-soft dark:text-slate-300">{n(s.visitors)} visitors, {s.engagedRate === null ? "engagement not available" : `${Math.round(s.engagedRate * 100)}% engaged`}{s.changePct !== null ? `, ${s.changePct > 0 ? "up" : "down"} ${Math.abs(s.changePct).toFixed(0)}% from the comparison period` : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <DataTable<BreakdownRow> title="Countries" columns={cols("country", "Country")} rows={r.countries ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("countries")} empty="No visits in this period." />
            <div className="grid gap-6 xl:grid-cols-2">
              <DataTable<BreakdownRow> title="Devices" columns={cols("device", "Device")} rows={r.devices ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("devices")} empty="No visits in this period." searchable={false} />
              <DataTable<BreakdownRow> title="New and returning" columns={cols("visitorType", "Visitors")} rows={r.visitorTypes ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("visitorTypes")} empty="No visits in this period." searchable={false} />
              <DataTable<BreakdownRow> title="Browsers" columns={cols("browser", "Browser")} rows={r.browsers ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("browsers")} empty="No visits in this period." />
              <DataTable<BreakdownRow> title="Operating systems" columns={cols("os", "System")} rows={r.systems ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("systems")} empty="No visits in this period." />
              <DataTable<BreakdownRow> title="Screen sizes" columns={cols("screen", "Size")} rows={r.screens ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("screens")} empty="No visits in this period." searchable={false} />
              <DataTable<BreakdownRow> title="Languages" columns={cols("language", "Language")} rows={r.languages ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("languages")} empty="No visits in this period." />
              <DataTable<BreakdownRow> title="Signed in or not" columns={cols("auth", "Status")} rows={r.auth ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("signedIn")} empty="No visits in this period." searchable={false} />
            </div>
          </div>
        )}
      </ReportFrame>
    </>
  );
};

AudiencePage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default AudiencePage;
