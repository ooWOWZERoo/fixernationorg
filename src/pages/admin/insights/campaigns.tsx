import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { DataTable, type Column } from "@/components/admin/insights/DataTable";
import { Panel, ReportFrame } from "@/components/admin/insights/ReportFrame";
import { useReport } from "@/components/admin/insights/useReport";
import { labelFor } from "@/lib/analytics/labels";
import type { AffiliateRow, AttributionRow, CampaignsReport, EmailCampaignRow } from "@/lib/analytics/campaign-reports";

const NA = "Not available";
const n = (v: number | null) => (v === null ? NA : v.toLocaleString("en-US"));
const usd = (cents: number | null) => (cents === null ? NA : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" }));
const rate = (v: number | null) => (v === null ? NA : `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}`);
const date = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function attributionColumns(dim: string, label: string): Column<AttributionRow>[] {
  return [
    { key: "key", label, render: (r) => <span className="font-semibold">{labelFor(dim, r.key)}</span>, value: (r) => labelFor(dim, r.key) },
    { key: "visits", label: "Visits", align: "right", render: (r) => n(r.visits) },
    { key: "visitors", label: "Visitors", align: "right", render: (r) => n(r.visitors) },
    { key: "registrations", label: "Accounts created", align: "right", help: "Accounts created during a visit credited to this row (last touch).", render: (r) => n(r.registrations) },
    { key: "memberships", label: "Memberships started", align: "right", render: (r) => n(r.memberships) },
    { key: "firstPayments", label: "First payments", align: "right", render: (r) => n(r.firstPayments) },
    { key: "revenueCents", label: "First-payment revenue", align: "right", help: "US dollar payments only.", render: (r) => usd(r.revenueCents) },
    { key: "registrationRate", label: "Accounts per 100 visitors", align: "right", render: (r) => rate(r.registrationRate) },
    { key: "membershipRate", label: "Memberships per 100 visitors", align: "right", render: (r) => rate(r.membershipRate) },
  ];
}

const emailColumns: Column<EmailCampaignRow>[] = [
  { key: "name", label: "Email campaign", render: (r) => <span className="font-semibold">{r.name}</span> },
  { key: "sentAt", label: "Sent", value: (r) => r.sentAt, render: (r) => date(r.sentAt) },
  { key: "sent", label: "Sent to", align: "right", render: (r) => n(r.sent) },
  { key: "delivered", label: "Delivered", align: "right", render: (r) => n(r.delivered) },
  { key: "opened", label: "Opened", align: "right", render: (r) => n(r.opened) },
  { key: "clicked", label: "Clicked", align: "right", render: (r) => n(r.clicked) },
  { key: "unsubscribed", label: "Unsubscribed", align: "right", render: (r) => n(r.unsubscribed) },
  { key: "siteVisits", label: "Website visits", align: "right", help: "Visits that arrived with a utm_campaign tag equal to the campaign name, written in lowercase with hyphens. A different tag will not match.", render: (r) => (r.siteVisits === null ? <span title={`No visits tagged "${r.tag}" were seen`}>None seen</span> : n(r.siteVisits)) },
  { key: "siteMemberships", label: "Memberships", align: "right", render: (r) => (r.siteVisits === null ? "None seen" : n(r.siteMemberships)) },
];

const affiliateColumns: Column<AffiliateRow>[] = [
  { key: "code", label: "Code", render: (r) => <span className="font-mono font-semibold">{r.code}</span> },
  { key: "name", label: "Name", render: (r) => r.name ?? "Unknown" },
  { key: "visits", label: "Visits with the code", align: "right", render: (r) => n(r.visits) },
  { key: "referrals", label: "Referral records", align: "right", help: "Accounts created with this code in these dates, from the referral records.", render: (r) => n(r.referrals) },
  { key: "trackedRegistrations", label: "Accounts from tracked visits", align: "right", render: (r) => n(r.trackedRegistrations) },
  { key: "trackedMemberships", label: "Memberships from tracked visits", align: "right", render: (r) => n(r.trackedMemberships) },
  { key: "commissionPendingCents", label: "Commission pending", align: "right", render: (r) => usd(r.commissionPendingCents) },
  { key: "commissionApprovedCents", label: "Approved", align: "right", render: (r) => usd(r.commissionApprovedCents) },
  { key: "commissionPaidCents", label: "Paid", align: "right", render: (r) => usd(r.commissionPaidCents) },
  { key: "commissionReversedCents", label: "Reversed", align: "right", render: (r) => usd(r.commissionReversedCents) },
];

const CampaignsPage: NextPageWithLayout = () => {
  const { state, reload, setQuery, reset, filters, query, exportHref } = useReport<CampaignsReport>("campaigns");
  return (
    <>
      <Head><title>Campaigns &amp; Affiliates | Fixer Nation Insights</title></Head>
      <ReportFrame<CampaignsReport>
        title="Campaigns & Affiliates"
        intro="Which channels, campaigns and referral codes bring visits, accounts and memberships."
        state={state} reload={reload} query={query} filters={filters} setQuery={setQuery} reset={reset}
        info={(r) => r.info} notes={(r) => r.notes}
      >
        {(r) => {
          const table = (title: string, description: string, dim: string, label: string, rows: AttributionRow[] | null, key: string, empty: string) => (
            <DataTable<AttributionRow>
              title={title} description={description} columns={attributionColumns(dim, label)} rows={rows ?? []}
              rowKey={(row, i) => `${key}-${row.key}-${i}`} exportHref={exportHref(key)} empty={rows === null ? "Not available for this period." : empty}
            />
          );
          return (
            <div className="space-y-6">
              <Panel title="How to read this page">
                <ul className="space-y-2 text-sm text-navy dark:text-white">
                  <li><strong>Credit goes to the visit that was open when it happened</strong> (last touch). Someone who arrived through search, left, then signed up from a saved link counts for the saved link.</li>
                  <li><strong>Only visitors who allowed analytics</strong> are credited, so the numbers here are a floor. The Funnels page shows how many real records exist beside each tracked count.</li>
                  <li><strong>Cost is not available.</strong> No marketing spend is recorded in Fixer Nation, so cost per signup and cost per membership are left out rather than guessed.</li>
                  <li><strong>Referral codes show traffic, not credit.</strong> Commissions follow the Affiliates and Commissions records, which this page only reads.</li>
                </ul>
                {r.outcomesNote && <p className="mt-3 rounded-lg border border-amber/40 bg-amber/10 p-3 text-xs text-navy dark:text-white">{r.outcomesNote}</p>}
              </Panel>
              {table("Conversions by channel", "Every visit belongs to one channel. Accounts and memberships are credited to the channel of the visit they happened in.", "channel", "Channel", r.channels, "channels", "No visits in this period.")}
              {table("Website campaigns", "Visits that carried a utm_campaign tag, and what they led to.", "campaign", "Campaign", r.campaigns, "campaigns", "No campaign-tagged visits in this period.")}
              {table("Promo codes seen", "Promo codes found on visit links. A code here is traffic, not a discount that was used.", "promo", "Code", r.promoCodes, "promos", "No visits arrived with a promo code in this period.")}
              <DataTable<EmailCampaignRow>
                title="Email campaigns sent" description="From the campaign records. Website visits are matched by the utm_campaign tag, so an email whose links were tagged differently shows None seen."
                columns={emailColumns} rows={r.emailCampaigns} rowKey={(row) => row.id} exportHref={exportHref("email")} empty="No email campaigns were sent in this period."
              />
              <DataTable<AffiliateRow>
                title="Affiliates and ambassadors" description="Referral records and commission records for these dates, next to the traffic that arrived with each code. Commission columns count records created in these dates."
                columns={affiliateColumns} rows={r.affiliates} rowKey={(row) => row.code} exportHref={exportHref("affiliates")} empty="No referral activity in this period."
              />
              <p className="text-xs text-ink-soft dark:text-slate-300">
                Affiliate settings and payouts live under <Link href="/admin/affiliates" className="font-bold underline">Affiliates</Link> and <Link href="/admin/commissions" className="font-bold underline">Commissions</Link>. Nothing on this page changes them.
              </p>
            </div>
          );
        }}
      </ReportFrame>
    </>
  );
};

CampaignsPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  return { props: {} };
};

export default CampaignsPage;
