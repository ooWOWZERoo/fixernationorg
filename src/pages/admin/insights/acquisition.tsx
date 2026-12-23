import Head from "next/head";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import { labelFor } from "@/lib/analytics/labels";
import type { AcquisitionReport, BreakdownRow } from "@/lib/analytics/reports";

const n = (v: number) => v.toLocaleString("en-US");

function columns(dim: string, nameLabel: string, comparing: boolean): Column<BreakdownRow>[] {
  const cols: Column<BreakdownRow>[] = [
    { key: "key", label: nameLabel, render: (r) => <span className="font-semibold">{labelFor(dim, r.key)}</span>, value: (r) => labelFor(dim, r.key) },
    { key: "sessions", label: "Visits", align: "right", render: (r) => n(r.sessions) },
    { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
    { key: "newVisitors", label: "New visitors", align: "right", render: (r) => n(r.newVisitors) },
    { key: "pageViews", label: "Page views", align: "right", render: (r) => n(r.pageViews) },
    { key: "engaged", label: "Engaged visits", align: "right", help: "Share of visits with 10 seconds of engagement or two or more page views.", value: (r) => (r.sessions ? r.engagedSessions / r.sessions : null), render: (r) => (r.sessions ? `${Math.round((r.engagedSessions / r.sessions) * 100)}%` : "Not available") },
  ];
  if (comparing) {
    cols.push({
      key: "change", label: "Visits vs comparison", align: "right",
      value: (r) => (r.previousSessions == null ? null : r.sessions - r.previousSessions),
      render: (r) => {
        if (r.previousSessions === null || r.previousSessions === undefined) return <span className="text-ink-soft dark:text-slate-300">Not available</span>;
        const d = r.sessions - r.previousSessions;
        return <span>{d > 0 ? "▲ +" : d < 0 ? "▼ " : "– "}{n(d)} <span className="text-ink-soft dark:text-slate-300">(was {n(r.previousSessions)})</span></span>;
      },
    });
  }
  return cols;
}

const AcquisitionPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<AcquisitionReport>("acquisition");
  return (
    <>
      <Head><title>Traffic Acquisition | Fixer Nation Insights</title></Head>
      <ReportFrame<AcquisitionReport>
        title="Traffic Acquisition"
        intro="Where visits come from: search, social, email, affiliate links and other websites. Each visit is sorted into one channel by its tags and referrer."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => {
          const c = r.compareRange !== null;
          const table = (title: string, description: string, dim: string, nameLabel: string, rows: BreakdownRow[] | null, exportKey: string, empty: string) => (
            <DataTable<BreakdownRow>
              title={title} description={description} columns={columns(dim, nameLabel, c)} rows={rows ?? []}
              rowKey={(row, i) => `${row.key}-${i}`} exportHref={exportHref(exportKey)} empty={rows === null ? "Not available for this period." : empty}
            />
          );
          return (
            <div className="space-y-6">
              <Panel title="How to read this page">
                <ul className="space-y-2 text-sm text-navy dark:text-white">
                  <li><strong>Last touch</strong> tables describe each visit: the tags on the link, or the website it came from. Several visits by one person can fall in different channels.</li>
                  <li><strong>First touch</strong> describes each new visitor&apos;s very first recorded visit, whenever it happened to fall.</li>
                  <li>These numbers show where visits come from. They do not decide affiliate credit or commissions. Those follow the rules and records under Affiliates and Commissions, which are unchanged.</li>
                  <li>A visit with no tags and no referring website counts as direct, which also includes visits from private messages, apps and browsers that hide the referrer.</li>
                </ul>
              </Panel>
              {table("Channels (last touch)", "Every visit belongs to one channel.", "channel", "Channel", r.channels, "channels", "No visits in this period.")}
              {table("Source and medium (last touch)", "From the utm_source and utm_medium tags on a link.", "sourceMedium", "Source / medium", r.sources, "sources", "No tagged visits in this period.")}
              {table("Campaigns (last touch)", "From the utm_campaign tag.", "campaign", "Campaign", r.campaigns, "campaigns", "No campaign-tagged visits in this period.")}
              {table("Referring websites (last touch)", "Only the website name is kept, never the page or its address.", "referrer", "Website", r.referrers, "referrers", "No visits from other websites in this period.")}
              {table("Landing pages (last touch)", "The first page of each visit.", "landing", "Page", r.landingPages, "landing", "No visits in this period.")}
              {table("Affiliate and ambassador codes seen", "Codes found on visit links. A code here is traffic, not a sale or a commission.", "affiliate", "Code", r.affiliates, "affiliates", "No visits arrived with a referral code in this period.")}
              {table("Promo codes seen", "Promo codes found on visit links.", "promo", "Code", r.promos, "promos", "No visits arrived with a promo code in this period.")}
              <DataTable<{ key: string | null; visitors: number }>
                title="New visitors by first touch" description="How each brand-new visitor first reached the site."
                columns={[
                  { key: "key", label: "Channel", value: (x) => labelFor("channel", x.key), render: (x) => <span className="font-semibold">{labelFor("channel", x.key)}</span> },
                  { key: "visitors", label: "New visitors", align: "right", render: (x) => n(x.visitors) },
                ]}
                rows={r.firstTouchChannels ?? []} rowKey={(x, i) => `${x.key}-${i}`} exportHref={exportHref("firstTouch")}
                empty={r.firstTouchChannels === null ? "Not available for this period." : "No new visitors in this period."}
              />
            </div>
          );
        }}
      </ReportFrame>
    </>
  );
};

AcquisitionPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default AcquisitionPage;
