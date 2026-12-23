import Head from "next/head";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import type { EventRow, PageRow, PagesReport, PathRow } from "@/lib/analytics/reports";

const n = (v: number) => v.toLocaleString("en-US");
const rate = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : null);
const name = (r: PageRow) => (r.content ? `${r.path} (${r.content})` : r.path);

const SPEED_HELP = "75th percentile from real visitors' browsers (field data). Shown only when at least one visitor reported it.";

const columns: Column<PageRow>[] = [
  { key: "page", label: "Page", value: name, render: (r) => <span className="break-all font-semibold">{name(r)}</span> },
  { key: "views", label: "Views", align: "right", render: (r) => n(r.views) },
  { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
  { key: "avgEngagement", label: "Avg engagement", align: "right", help: "Time the page was in view with activity, per view.", value: (r) => (r.views ? r.engagedMs / r.views / 1000 : null), render: (r) => (r.views ? `${(r.engagedMs / r.views / 1000).toFixed(1)}s` : "Not available") },
  { key: "scroll50", label: "Reached 50%", align: "right", help: "Share of views that scrolled halfway. Pages that fit on one screen are not counted.", value: (r) => rate(r.scroll50, r.views), render: (r) => { const v = rate(r.scroll50, r.views); return v === null || r.scroll25 + r.scroll50 + r.scroll75 + r.scroll100 === 0 ? "Not available" : `${v}%`; } },
  { key: "scroll100", label: "Reached end", align: "right", value: (r) => rate(r.scroll100, r.views), render: (r) => { const v = rate(r.scroll100, r.views); return v === null || r.scroll25 + r.scroll50 + r.scroll75 + r.scroll100 === 0 ? "Not available" : `${v}%`; } },
  { key: "ctaClicks", label: "Button clicks", align: "right", render: (r) => n(r.ctaClicks) },
  { key: "downloads", label: "Downloads", align: "right", render: (r) => n(r.downloads) },
  { key: "entrances", label: "Landed here", align: "right", render: (r) => (r.content ? "" : n(r.entrances)) },
  { key: "exits", label: "Left from here", align: "right", render: (r) => (r.content ? "" : n(r.exits)) },
  { key: "lcp", label: "Load speed (LCP)", align: "right", help: SPEED_HELP, value: (r) => r.lcpP75, render: (r) => (r.lcpP75 === null ? "Not measured" : `${(r.lcpP75 / 1000).toFixed(1)}s`) },
  { key: "inp", label: "Response (INP)", align: "right", help: SPEED_HELP + " Approximate.", value: (r) => r.inpP75, render: (r) => (r.inpP75 === null ? "Not measured" : `${r.inpP75}ms`) },
  { key: "cls", label: "Shift (CLS)", align: "right", help: SPEED_HELP, value: (r) => r.clsP75, render: (r) => (r.clsP75 === null ? "Not measured" : r.clsP75.toFixed(2)) },
];

const pathColumns: Column<PathRow>[] = [
  { key: "from", label: "From", render: (r) => <span className="break-all">{r.from}</span> },
  { key: "arrow", label: "", render: () => <span aria-label="to">→</span>, value: () => null },
  { key: "to", label: "To", render: (r) => <span className="break-all">{r.to}</span> },
  { key: "count", label: "Times", align: "right", render: (r) => n(r.count) },
];

const clickNames: Record<string, string> = { cta_click: "Button or call to action", file_download: "Download", outbound_click: "Link to another website" };
const clickColumns: Column<EventRow>[] = [
  { key: "kind", label: "Type", value: (r) => clickNames[r.name] ?? r.name, render: (r) => clickNames[r.name] ?? r.name },
  { key: "detail", label: "Which one", render: (r) => <span className="break-all">{r.detail || "Not named"}</span> },
  { key: "count", label: "Clicks", align: "right", render: (r) => n(r.count) },
];

const PagesPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<PagesReport>("pages");
  return (
    <>
      <Head><title>Pages &amp; Behavior | Fixer Nation Insights</title></Head>
      <ReportFrame<PagesReport>
        title="Pages & Behavior"
        intro="Which pages people read, how long they stay, how far they scroll, what they click, and how fast the pages feel."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        show={{ compare: false, filters: true }} info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800"><p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Page views</p><p className="mt-2 font-display text-4xl text-navy dark:text-white">{n(r.pages.reduce((s, p) => s + p.views, 0))}</p></div>
              <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800"><p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Pages seen</p><p className="mt-2 font-display text-4xl text-navy dark:text-white">{n(r.pages.length)}</p></div>
              <div className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800"><p className="text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Page not found</p><p className="mt-2 font-display text-4xl text-navy dark:text-white">{n(r.notFound.count)}</p><p className="mt-1 text-xs text-ink-soft dark:text-slate-300">Visits to a missing page. The address that was tried is never stored.</p></div>
            </div>
            <DataTable<PageRow>
              title="Pages" description="Blog posts, Morning Boost entries and similar public content are listed one by one. Everything else is listed by page."
              columns={columns} rows={r.pages} rowKey={(row, i) => `${row.path}-${row.content}-${i}`} exportHref={exportHref("pages")} pageSize={25}
              empty="No page views were recorded in this period."
            />
            <DataTable<PathRow>
              title="Common paths" description="The pages people go to next, counted from one page to the next within a visit."
              columns={pathColumns} rows={r.paths} rowKey={(row, i) => `${row.from}-${row.to}-${i}`} exportHref={exportHref("paths")} searchable={false}
              empty="Not enough visits yet to show common paths."
            />
            <DataTable<EventRow>
              title="Clicks, downloads and outside links" description="Only buttons the site has marked, files people download, and links to other websites. Nothing else on the page is tracked."
              columns={clickColumns} rows={r.clicks} rowKey={(row, i) => `${row.name}-${row.detail}-${i}`} exportHref={exportHref("clicks")}
              empty="No clicks of these kinds were recorded in this period."
            />
            <Panel title="About these numbers">
              <p className="text-sm text-navy dark:text-white">Nothing here records a visitor&apos;s screen, keystrokes or anything typed into a form. Pages that are private to a member, like check-ins and reflections, are never tracked.</p>
            </Panel>
          </div>
        )}
      </ReportFrame>
    </>
  );
};

PagesPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default PagesPage;
