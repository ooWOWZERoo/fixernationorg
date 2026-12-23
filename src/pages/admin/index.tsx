import Link from "next/link";
import { AdminWorkspace, MembershipTrendPanel } from "@/components/admin/AdminWorkspace";
import { ADMIN_WORKSPACES, adminWorkspaceHref, getAdminWorkspace } from "@/lib/admin-workspaces";
import { loadAdminWorkspace, loadMembershipTrend, type WorkspaceData, type MembershipTrend } from "@/lib/admin-workspace-data";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { dashboardInsights } from "@/lib/admin-insights";
import { FreshnessBar, HeroCard, InsightCard, Panel, StatStrip, StatusChip, type StatTileData } from "@/components/dashboard/parts";
import { EMPTY_NEEDS, FAILED_ENROLLMENT_DAYS, needsYouRows, type NeedsCounts } from "@/lib/insights/dashboard-needs";
import { daysAgoDate, moneyCents, plural, startOfMonth } from "@/lib/admin-stats";
import { withTerritoryRequests } from "@/lib/territory-requests";
import { LiveVisitorsTile } from "@/components/admin/insights/LiveVisitorsTile";
import AffiliateCoverageMap, { type StateAffiliate } from "@/components/admin/AffiliateCoverageMap";
import { normalizeStateAbbr } from "@/lib/us-states";
import type { NextPageWithLayout } from "@/types/next";

// SP-67 Stage 4 — UserMembership isn't known to the local Prisma client yet.
type ActiveMembersDb = {
  userMembership: {
    count: (a: Record<string, unknown>) => Promise<number>;
  };
};

interface Stats {
  totalUsers: number;
  activeMembers: number;
  activeProducts: number;
  newThisWeek: number;
  newLastWeek: number;
}

interface BookSales {
  monthCents: number;
  orders: number;
}

interface RecentUser {
  id: string;
  name: string | null;
  email: string;
  role: string;
  createdAt: string;
}

interface AppFunnel {
  needsReview: number;
  underReview: number;
  awaitingApplicant: number;
  conditionallyAccepted: number;
  accepted: number;
  onboarding: number;
  territoryPending: number;
  paymentPending: number;
  active: number;
  declined: number;
  expired: number;
  totalProviders: number;
  totalAmbassadors: number;
}

interface ConversionMetrics {
  totalSubmitted: number;
  totalAccepted: number;
  totalPaid: number;
  totalActive: number;
  avgDaysToReview: number | null;
}

interface ActivationSummary {
  activeProviders: number;
  activeAmbassadors: number;
  providersWithAffiliate: number;
  ambassadorsWithAffiliate: number;
  ambassadorsWithTerritory: number;
  totalActiveAffiliates: number;
}

interface EmailHealth {
  failureCount24h: number;
  lastFailure: { to: string; errorMessage: string; occurredAt: string } | null;
  showBanner: boolean;
}

interface Props {
  stats: Stats;
  needs: NeedsCounts;
  bookSales: BookSales;
  recentUsers: RecentUser[];
  funnel: AppFunnel;
  conversion: ConversionMetrics;
  activation: ActivationSummary;
  emailHealth: EmailHealth;
  affiliatesByState: Record<string, StateAffiliate[]>;
  loadedAt: string;
  workspace?: WorkspaceData | null;
  membershipTrend?: MembershipTrend | null;
}

const QUICK_ACTIONS = [
  { label: "+ New Product", href: "/admin/products/new", primary: true },
  { label: "Manage Users", href: "/admin/users", primary: false },
  { label: "Site Settings", href: "/admin/settings", primary: false },
  { label: "View Site ↗", href: "/", primary: false, external: true },
];

function pct(num: number, denom: number): string {
  if (denom === 0) return "—";
  return `${Math.round((num / denom) * 100)}%`;
}

function rate(num: number, denom: number): string {
  if (denom === 0) return "—";
  return `${pct(num, denom)} (${num} / ${denom})`;
}

// "Last week: 4 (up 2)" -- the change in words, not just colour or an arrow.
function weekTrend(thisWeek: number, lastWeek: number): string {
  const diff = thisWeek - lastWeek;
  const change = diff === 0 ? "same" : diff > 0 ? `up ${diff}` : `down ${Math.abs(diff)}`;
  return `Last week: ${lastWeek} (${change})`;
}

const AdminDashboard: NextPageWithLayout<Props> = ({
  stats,
  needs,
  bookSales,
  recentUsers,
  funnel,
  conversion,
  activation,
  emailHealth,
  affiliatesByState,
  loadedAt,
  workspace,
  membershipTrend,
}) => {
  const [emailBannerDismissed, setEmailBannerDismissed] = useState(false);
  const [dismissing, setDismissing] = useState(false);

  const handleDismissEmailBanner = async () => {
    setDismissing(true);
    try {
      await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "email_failure_banner_dismissed_at", value: new Date().toISOString() }),
      });
      setEmailBannerDismissed(true);
    } finally {
      setDismissing(false);
    }
  };

  const conversionCards = [
    {
      label: "Application → Accepted",
      value: pct(conversion.totalAccepted, conversion.totalSubmitted),
      sub: `${conversion.totalAccepted} of ${conversion.totalSubmitted} submitted`,
    },
    {
      label: "Accepted → Paid",
      value: pct(conversion.totalPaid, conversion.totalAccepted),
      sub: `${conversion.totalPaid} of ${conversion.totalAccepted} accepted`,
    },
    {
      label: "Paid → Active",
      value: pct(conversion.totalActive, conversion.totalPaid),
      sub: `${conversion.totalActive} of ${conversion.totalPaid} paid`,
    },
    {
      label: "Avg time to review",
      value: conversion.avgDaysToReview !== null ? `${conversion.avgDaysToReview}d` : "—",
      sub: "submitted → reviewed (active only)",
    },
  ];

  const emailFailing = emailHealth.showBanner && !emailBannerDismissed;
  const insights = dashboardInsights({
    funnel,
    conversion,
    activation,
    emailFailures24h: emailFailing ? emailHealth.failureCount24h : 0,
    pastDueMemberships: needs.pastDueMemberships,
    pendingTerritoryRequests: needs.pendingTerritoryRequests,
    unreadContactMessages: needs.unreadContactMessages,
  });

  const needRows = needsYouRows(needs);

  const statTiles: StatTileData[] = [
    { label: "Total users", value: stats.totalUsers, href: "/admin/users" },
    { label: "Active members", value: stats.activeMembers, href: "/admin/memberships" },
    { label: "Active products", value: stats.activeProducts, href: "/admin/products" },
    {
      label: "New this week",
      value: stats.newThisWeek,
      hint: weekTrend(stats.newThisWeek, stats.newLastWeek),
      href: "/admin/users",
    },
    {
      label: "Book sales this month",
      value: moneyCents(bookSales.monthCents),
      hint: `${plural(bookSales.orders, "paid order")}`,
      href: "/admin/book-orders",
    },
  ];

  if (workspace) return <AdminWorkspace key={workspace.key} data={workspace} loadedAt={loadedAt} trend={membershipTrend} metrics={workspace.key === "analytics" ? [
    {label:"Active members",value:stats.activeMembers,href:"/admin/memberships"},
    {label:"New users this week",value:stats.newThisWeek,href:"/admin/users"},
    {label:"Application acceptance",value:pct(conversion.totalAccepted,conversion.totalSubmitted),href:"/admin/applications"},
    {label:"Paid book sales this month",value:moneyCents(bookSales.monthCents),href:"/admin/book-orders"},
  ] : workspace.key === "commerce" ? [
    {label:"Active members",value:stats.activeMembers,href:"/admin/memberships"},
    {label:"Active products",value:stats.activeProducts,href:"/admin/products"},
    {label:"Paid book sales this month",value:moneyCents(bookSales.monthCents),href:"/admin/book-orders"},
  ] : workspace.key==="partners" ? [
    {label:"Active providers",value:activation.activeProviders,href:"/admin/applications"},
    {label:"Active ambassadors",value:activation.activeAmbassadors,href:"/admin/applications"},
    {label:"Active affiliate assignments",value:activation.totalActiveAffiliates,href:"/admin/affiliates"},
    {label:"Pending territory requests",value:needs.pendingTerritoryRequests,href:"/admin/territory-requests"},
  ] : []}/>;

  return (
    <div>
      <div className="mb-6 rounded-2xl border border-navy/10 bg-white px-5 py-6 shadow-[0_14px_32px_-28px_rgba(20,40,56,0.4)] dark:border-slate-700 dark:bg-slate-800 sm:px-7">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="mb-2 text-xs font-bold uppercase tracking-widest text-navy dark:text-sky-300">Organization management</p>
            <h1 className="font-display text-3xl font-normal text-navy dark:text-slate-100 sm:text-4xl">Fixer Nation Command Center</h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">Membership, engagement, content and operational priorities.</p>
          </div>
          <FreshnessBar loadedAt={loadedAt} />
        </div>
        <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="Workspace shortcuts">
          {ADMIN_WORKSPACES.map(w=>({href:adminWorkspaceHref(w.key),label:w.label})).map((workspace) => (
            <Link key={workspace.href} href={workspace.href} className="rounded-lg border border-navy/15 bg-cream px-3 py-2 text-xs font-bold text-navy no-underline hover:border-navy/50 hover:bg-cream-panel dark:border-slate-600 dark:bg-slate-900 dark:text-sky-200 dark:hover:bg-slate-700">{workspace.label}</Link>
          ))}
        </div>
      </div>

      {emailHealth.showBanner && !emailBannerDismissed && (
        <div id="email-health" className="mb-8 scroll-mt-20 rounded-xl border border-red-200 bg-red-50 p-5 dark:border-red-900 dark:bg-red-950">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-red-500 motion-safe:animate-pulse" />
            <div className="flex-1">
              <p className="text-sm font-bold text-red-800 dark:text-red-200">
                Outgoing email is failing — {emailHealth.failureCount24h} failed send
                {emailHealth.failureCount24h !== 1 ? "s" : ""} in the last 24 hours
              </p>
              <p className="mt-1 text-sm text-red-700 dark:text-red-300">
                Password resets, verification emails, Morning Boost, and campaigns may not be
                reaching recipients right now.
              </p>
              {emailHealth.lastFailure && (
                <p className="mt-2 text-xs text-red-700 dark:text-red-300">
                  Most recent: <span className="font-mono">{emailHealth.lastFailure.errorMessage}</span>
                  {" "}(to {emailHealth.lastFailure.to}, {new Date(emailHealth.lastFailure.occurredAt).toLocaleString()})
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={handleDismissEmailBanner}
              disabled={dismissing}
              className="shrink-0 rounded-md border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50 dark:border-red-800 dark:bg-red-900 dark:text-red-100 dark:hover:bg-red-800"
            >
              {dismissing ? "Dismissing…" : "Dismiss"}
            </button>
          </div>
        </div>
      )}

      <HeroCard
        eyebrow="Applications to review"
        value={funnel.needsReview}
        line={
          funnel.needsReview > 0
            ? `${funnel.needsReview === 1 ? "One application is" : "These applications are"} waiting for a first look.`
            : "Nothing is waiting for review right now."
        }
        href="/admin/applications?tab=QUEUE"
        linkLabel={funnel.needsReview > 0 ? "Open the queue" : "View applications"}
        needsAction={funnel.needsReview > 0}
      />

      <StatStrip tiles={statTiles} className="!mb-8" />
      <LiveVisitorsTile />
      <div className="grid items-start gap-5 xl:grid-cols-[1.35fr_1fr]"><MembershipTrendPanel trend={membershipTrend ?? null}/>
      <Panel title="Needs you">
        {needRows.length === 0 ? (
          <p className="flex items-center gap-3 px-5 py-4 text-sm text-slate-800 dark:text-slate-100">
            <StatusChip tone="ok">All clear</StatusChip>
            Nothing is waiting on you right now.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-700">
            {needRows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <span className="min-w-10 shrink-0 font-display text-2xl tabular-nums text-slate-900 dark:text-slate-100">
                  {r.count.toLocaleString("en-US")}
                </span>
                <p className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100">{r.text}</p>
                <StatusChip tone={r.tone}>{r.tone === "action" ? "Act now" : "Waiting"}</StatusChip>
                <Link
                  href={r.href}
                  className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy/80 dark:text-sky-300 dark:hover:text-sky-200"
                >
                  {r.linkLabel}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel></div>

      {insights.length > 0 && (
        <Panel title="What to look at">
          <ul className="divide-y divide-slate-100 dark:divide-slate-700">
            {insights.map((i) => (
              <InsightCard key={i.id} tone={i.tone} text={i.text} href={i.href} linkLabel={i.linkLabel} />
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Quick actions">
        <div className="flex flex-wrap gap-3 px-5 py-4">
          {QUICK_ACTIONS.map((a) =>
            a.external ? (
              <a
                key={a.label}
                href={a.href}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 no-underline transition-colors hover:bg-slate-50 dark:border-slate-600 dark:text-slate-100 dark:hover:bg-slate-700"
              >
                {a.label}
              </a>
            ) : (
              <Link
                key={a.label}
                href={a.href}
                className={[
                  "rounded-lg px-4 py-2 text-sm font-semibold no-underline transition-colors",
                  a.primary
                    ? "bg-navy text-white hover:bg-navy/90 dark:bg-amber dark:text-navy-dark dark:hover:bg-amber-dark"
                    : "border border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-100 dark:hover:bg-slate-700",
                ].join(" ")}
              >
                {a.label}
              </Link>
            )
          )}
        </div>
      </Panel>

      {/* Application funnel */}
      <div className="mb-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-700 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Applications</h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {funnel.totalProviders}P / {funnel.totalAmbassadors}A total
            </span>
            <Link href="/admin/applications" className="text-xs font-medium text-navy dark:text-sky-300 no-underline hover:text-navy/80 dark:hover:text-sky-200">
              View all →
            </Link>
          </div>
        </div>
        <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 dark:divide-slate-700 sm:grid-cols-4">
          {[
            { label: "Needs review",        value: funnel.needsReview,           color: "text-amber-600 dark:text-amber-300",  href: "/admin/applications?tab=QUEUE" },
            { label: "Under review",         value: funnel.underReview,           color: "text-blue-600",   href: "/admin/applications?tab=ACTIVE" },
            { label: "Awaiting applicant",   value: funnel.awaitingApplicant,     color: "text-purple-600", href: "/admin/applications?tab=ACTIVE" },
            { label: "Conditionally accepted", value: funnel.conditionallyAccepted, color: "text-teal-600",   href: "/admin/applications?tab=ACTIVE" },
            { label: "Accepted",             value: funnel.accepted,              color: "text-green-600",  href: "/admin/applications?tab=ACCEPTED" },
            { label: "Onboarding",           value: funnel.onboarding,            color: "text-teal-600",   href: "/admin/applications?tab=ACCEPTED" },
            { label: "Territory pending",    value: funnel.territoryPending,      color: "text-sky-600",    href: "/admin/applications?tab=ACCEPTED" },
            { label: "Payment pending",      value: funnel.paymentPending,        color: "text-sky-600",    href: "/admin/applications?tab=ACCEPTED" },
            { label: "Active",               value: funnel.active,                color: "text-green-700",  href: "/admin/applications?tab=ACCEPTED" },
            { label: "Declined",             value: funnel.declined,              color: "text-slate-500 dark:text-slate-400",  href: "/admin/applications?tab=CLOSED" },
            { label: "Expired",              value: funnel.expired,               color: "text-slate-500 dark:text-slate-400",  href: "/admin/applications?tab=CLOSED" },
          ].map((row) => (
            <Link
              key={row.label}
              href={row.href}
              className="flex flex-col gap-0.5 px-5 py-4 no-underline hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
            >
              <span className={`text-2xl font-bold ${row.color}`}>{row.value}</span>
              <span className="text-xs text-slate-500 dark:text-slate-400">{row.label}</span>
            </Link>
          ))}
        </div>
      </div>

      {/* Conversion rates */}
      <div id="operational-performance" className="mb-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
        <div className="border-b border-slate-100 dark:border-slate-700 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Conversion</h2>
        </div>
        <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 dark:divide-slate-700 lg:grid-cols-4">
          {conversionCards.map((card) => (
            <div key={card.label} className="flex flex-col gap-0.5 px-5 py-4">
              <span className="text-2xl font-bold text-slate-800 dark:text-slate-100">{card.value}</span>
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{card.label}</span>
              <span className="text-xs text-slate-500 dark:text-slate-400">{card.sub}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Activation summary */}
      <div className="mb-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
        <div className="border-b border-slate-100 dark:border-slate-700 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Activation</h2>
        </div>
        <div className="grid grid-cols-2 divide-x divide-y divide-slate-100 dark:divide-slate-700 sm:grid-cols-3">
          <div className="px-5 py-4">
            <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{activation.activeProviders}</p>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Active SPs</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {activation.providersWithAffiliate} with affiliate
              {activation.activeProviders > 0 && (
                <> ({Math.round((activation.providersWithAffiliate / activation.activeProviders) * 100)}%)</>
              )}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{activation.activeAmbassadors}</p>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Active BAs</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {activation.ambassadorsWithTerritory} with territory
              {" · "}
              {activation.ambassadorsWithAffiliate} with affiliate
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{activation.totalActiveAffiliates}</p>
            <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Active affiliates</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {rate(activation.totalActiveAffiliates, activation.activeProviders + activation.activeAmbassadors)} affiliate activation
            </p>
          </div>
        </div>
      </div>

      {/* Affiliate coverage map */}
      <AffiliateCoverageMap affiliatesByState={affiliatesByState} />

      {/* Recent sign-ups */}
      <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-700 px-5 py-4">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Recent Sign-ups</h2>
          <Link href="/admin/users" className="text-xs font-medium text-navy dark:text-sky-300 no-underline hover:text-navy/80 dark:hover:text-sky-200">
            View all →
          </Link>
        </div>
        {recentUsers.length === 0 ? (
          <p className="p-6 text-sm text-slate-500 dark:text-slate-400">No users yet.</p>
        ) : (
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-700">
            <thead>
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">User</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Role</th>
                <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Joined</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50 dark:divide-slate-700">
              {recentUsers.map((user) => (
                <tr key={user.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                  <td className="px-4 py-3">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{user.name ?? "—"}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{user.email}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex rounded-full bg-navy/10 px-2 py-0.5 text-xs font-medium text-navy dark:text-sky-300">
                      {user.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    {new Date(user.createdAt).toLocaleDateString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
};

AdminDashboard.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const definition = getAdminWorkspace(context.query.workspace);
  const [workspace, membershipTrend] = await Promise.all([definition ? loadAdminWorkspace(definition) : Promise.resolve(null), !definition || definition.key === "analytics" ? loadMembershipTrend() : Promise.resolve(null)]);

  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  const twoWeeksAgo = new Date(weekAgo);
  twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 7);
  const monthStart = startOfMonth();

  const ACCEPTED_STATUSES = [
    "ACCEPTED_ONBOARDING_REQUIRED",
    "ONBOARDING_IN_PROGRESS",
    "TERRITORY_PENDING",
    "PAYMENT_PENDING",
    "PAYMENT_FAILED",
    "ACTIVE",
    "APPROVED",
  ];

  try {
    const [
      totalUsers,
      activeMembers,
      activeProducts,
      newThisWeek,
      recentUsers,
      appCounts,
      totalSubmitted,
      totalPaid,
      avgDurationRows,
      activeAffiliates,
      providerAffiliates,
      ambassadorAffiliates,
      ambassadorsWithTerritory,
      failureCount24h,
      lastFailure,
      emailBannerDismissedSetting,
      lastSuccessSetting,
      coverageRows,
      newLastWeek,
      pastDueMemberships,
      pendingTerritoryRequests,
      unreadContactMessages,
      newQuestions,
      pendingGroupRequests,
      failedEnrollments,
      draftReleaseNotes,
      bookSalesAgg,
    ] = await Promise.all([
      db.user.count(),
      // Active Members now reflects real UserMembership status (paid or gift),
      // not User.role — a PAST_DUE/CANCELED subscriber with a stale role would
      // otherwise still be counted as active.
      (db as never as ActiveMembersDb).userMembership.count({
        where: { status: { in: ["ACTIVE", "TRIALING"] } },
      }),
      db.product.count({ where: { active: true } }),
      db.user.count({ where: { createdAt: { gte: weekAgo } } }),
      db.user.findMany({
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, name: true, email: true, role: true, createdAt: true },
      }),
      db.userApplication.groupBy({
        by: ["status", "type"],
        _count: { _all: true },
      }),
      db.userApplication.count({ where: { submittedAt: { not: null } } }),
      db.onboardingRecord.count({
        where: { paymentStatus: { in: ["COMPLETED", "WAIVED"] } },
      }),
      db.$queryRaw<[{ avg_days: number | null }]>`
        SELECT ROUND(
          AVG(EXTRACT(EPOCH FROM ("reviewedAt" - "submittedAt")) / 86400)::numeric,
          1
        )::float AS avg_days
        FROM "UserApplication"
        WHERE status = 'ACTIVE'
          AND "submittedAt" IS NOT NULL
          AND "reviewedAt" IS NOT NULL
      `,
      db.affiliateAssignment.count({ where: { status: "ACTIVE" } }),
      db.affiliateAssignment.count({
        where: { status: "ACTIVE", application: { type: "PROVIDER" } },
      }),
      db.affiliateAssignment.count({
        where: { status: "ACTIVE", application: { type: "AMBASSADOR" } },
      }),
      db.userApplication.count({
        where: {
          type: "AMBASSADOR",
          status: "ACTIVE",
          territoryAssignments: { some: { status: "ACTIVE" } },
        },
      }),
      db.emailFailure.count({ where: { occurredAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } } }),
      db.emailFailure.findFirst({
        orderBy: { occurredAt: "desc" },
        select: { to: true, errorMessage: true, occurredAt: true },
      }),
      db.setting.findUnique({ where: { key: "email_failure_banner_dismissed_at" } }),
      db.setting.findUnique({ where: { key: "last_successful_send_at" } }),
      // Coverage map source rows. "Active affiliate" here is exactly the
      // definition the Active affiliates stat above uses —
      // AffiliateAssignment.status ACTIVE — joined with an ACTIVE
      // TerritoryAssignment for the territory side. Pending and rejected
      // TerritoryRequests never create a TerritoryAssignment at all, and an
      // approved cross-state change marks the old row TRANSFERRED rather
      // than leaving it ACTIVE, so this filter drops the previous state's
      // count on its own.
      db.territoryAssignment.findMany({
        where: {
          status: "ACTIVE",
          user: { affiliateAssignments: { some: { status: "ACTIVE" } } },
        },
        select: {
          userId: true,
          territory: { select: { state: true, county: true } },
          user: {
            select: {
              name: true,
              email: true,
              affiliateAssignments: {
                where: { status: "ACTIVE" },
                select: { id: true, status: true },
                orderBy: { createdAt: "asc" },
                take: 1,
              },
            },
          },
        },
      }),
      // Week before the one counted in newThisWeek (same definition, same
      // unfiltered user table), so the two numbers compare like for like.
      db.user.count({ where: { createdAt: { gte: twoWeeksAgo, lt: weekAgo } } }),
      // "Needs you" inbox counts. Each is the same status the matching admin
      // page treats as waiting on a person.
      (db as never as ActiveMembersDb).userMembership.count({ where: { status: "PAST_DUE" } }),
      withTerritoryRequests(db).territoryRequest.count({ where: { status: "PENDING" } }),
      db.contactMessage.count({ where: { status: "NEW" } }),
      db.fixerQuestion.count({ where: { status: "NEW" } }),
      db.groupRequest.count({ where: { status: "PENDING" } }),
      db.automationEnrollment.count({
        where: { status: "FAILED", enrolledAt: { gte: daysAgoDate(FAILED_ENROLLMENT_DAYS) } },
      }),
      db.releaseNote.count({ where: { publishedAt: null } }),
      // Real Stripe purchases only: admin-granted test orders collect no payment.
      db.bookOrder.aggregate({
        // `source` is cast through never: a stale local Prisma client may not
        // know the field yet, while the generated client on deploy does.
        where: {
          source: "STRIPE",
          status: { in: ["PAID", "SHIPPED", "DELIVERED"] },
          createdAt: { gte: monthStart },
        } as never,
        _sum: { amountPaid: true },
        _count: { _all: true },
      }),
    ]);

    // Dismissing hides the banner, but only until a NEW failure happens —
    // if one arrives after the dismiss timestamp, the banner reappears
    // automatically rather than staying silenced through a real recurrence.
    const dismissedAt = emailBannerDismissedSetting ? new Date(emailBannerDismissedSetting.value) : null;
    // A rolling 24h failure count alone can't tell "still broken" apart from
    // "failed earlier, already recovered" -- it kept showing red for a full
    // day after a real hosting suspension was lifted and mail was flowing
    // again (confirmed via the actual cPanel delivery report, which showed a
    // real successful send minutes after the last recorded failure). Only
    // show the banner if the latest failure is actually newer than the
    // latest known successful send.
    const lastSuccessAt = lastSuccessSetting ? new Date(lastSuccessSetting.value) : null;
    const recoveredSinceLastFailure = !!(lastFailure && lastSuccessAt && lastSuccessAt > lastFailure.occurredAt);
    const showEmailBanner =
      failureCount24h > 0 &&
      !recoveredSinceLastFailure &&
      (!dismissedAt || (lastFailure && lastFailure.occurredAt > dismissedAt));

    const countFor = (statuses: string[], type?: string) =>
      appCounts
        .filter((r) => statuses.includes(r.status) && (type ? r.type === type : true))
        .reduce((sum, r) => sum + r._count._all, 0);

    const ALL_NON_DRAFT = [
      "PENDING","SUBMITTED","RESUBMITTED","UNDER_REVIEW","ADDITIONAL_INFO_REQUIRED",
      "CONDITIONALLY_ACCEPTED","ACCEPTED_ONBOARDING_REQUIRED","ONBOARDING_IN_PROGRESS",
      "TERRITORY_PENDING","PAYMENT_PENDING","PAYMENT_FAILED","ACTIVE","APPROVED",
      "DECLINED","REJECTED","EXPIRED","WITHDRAWN",
    ];

    const funnel: AppFunnel = {
      needsReview:           countFor(["PENDING", "SUBMITTED", "RESUBMITTED"]),
      underReview:           countFor(["UNDER_REVIEW"]),
      awaitingApplicant:     countFor(["ADDITIONAL_INFO_REQUIRED"]),
      conditionallyAccepted: countFor(["CONDITIONALLY_ACCEPTED"]),
      accepted:              countFor(["ACCEPTED_ONBOARDING_REQUIRED"]),
      onboarding:            countFor(["ONBOARDING_IN_PROGRESS"]),
      territoryPending:      countFor(["TERRITORY_PENDING"]),
      paymentPending:        countFor(["PAYMENT_PENDING", "PAYMENT_FAILED"]),
      active:                countFor(["ACTIVE", "APPROVED"]),
      declined:              countFor(["DECLINED", "REJECTED"]),
      expired:               countFor(["EXPIRED", "WITHDRAWN"]),
      totalProviders:        countFor(ALL_NON_DRAFT, "PROVIDER"),
      totalAmbassadors:      countFor(ALL_NON_DRAFT, "AMBASSADOR"),
    };

    const totalAccepted = countFor(ACCEPTED_STATUSES);
    const totalActive = countFor(["ACTIVE", "APPROVED"]);
    const avgDays = avgDurationRows[0]?.avg_days;

    // Keyed state -> userId so an affiliate holding several counties in one
    // state collapses to a single row there, while still counting separately
    // in each state they cover.
    const coverage = new Map<string, Map<string, StateAffiliate>>();

    for (const row of coverageRows) {
      const stateAbbr = normalizeStateAbbr(row.territory.state);
      const affiliate = row.user?.affiliateAssignments[0];
      // A territory scoped to a region rather than a state, or assigned to an
      // application with no user yet, has nowhere to land on the map.
      if (!stateAbbr || !row.userId || !affiliate) continue;

      let byUser = coverage.get(stateAbbr);
      if (!byUser) {
        byUser = new Map<string, StateAffiliate>();
        coverage.set(stateAbbr, byUser);
      }

      let entry = byUser.get(row.userId);
      if (!entry) {
        entry = {
          assignmentId: affiliate.id,
          name: row.user?.name?.trim() || row.user?.email || "Unnamed affiliate",
          counties: [],
          status: affiliate.status,
        };
        byUser.set(row.userId, entry);
      }

      const county = row.territory.county?.trim();
      if (county && !entry.counties.includes(county)) entry.counties.push(county);
    }

    const affiliatesByState: Record<string, StateAffiliate[]> = {};
    for (const [stateAbbr, byUser] of coverage) {
      affiliatesByState[stateAbbr] = Array.from(byUser.values())
        .map((entry) => ({ ...entry, counties: entry.counties.sort((a, b) => a.localeCompare(b)) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    }

    return {
      props: {
        stats: { totalUsers, activeMembers, activeProducts, newThisWeek, newLastWeek },
        needs: {
          pastDueMemberships,
          pendingTerritoryRequests,
          unreadContactMessages,
          newQuestions,
          pendingGroupRequests,
          failedEnrollments,
          draftReleaseNotes,
        },
        bookSales: { monthCents: bookSalesAgg._sum.amountPaid ?? 0, orders: bookSalesAgg._count._all },
        recentUsers: JSON.parse(JSON.stringify(recentUsers)),
        funnel,
        conversion: {
          totalSubmitted,
          totalAccepted,
          totalPaid,
          totalActive,
          avgDaysToReview: avgDays !== null && avgDays !== undefined ? Number(avgDays) : null,
        },
        activation: {
          activeProviders: countFor(["ACTIVE", "APPROVED"], "PROVIDER"),
          activeAmbassadors: countFor(["ACTIVE", "APPROVED"], "AMBASSADOR"),
          providersWithAffiliate: providerAffiliates,
          ambassadorsWithAffiliate: ambassadorAffiliates,
          ambassadorsWithTerritory,
          totalActiveAffiliates: activeAffiliates,
        },
        emailHealth: {
          failureCount24h,
          lastFailure: lastFailure ? JSON.parse(JSON.stringify(lastFailure)) : null,
          showBanner: showEmailBanner,
        },
        affiliatesByState,
        loadedAt: new Date().toISOString(),
        workspace,
        membershipTrend,
      },
    };
  } catch (e) {
    console.error("[admin/dashboard] getServerSideProps error:", e);
    const emptyFunnel: AppFunnel = {
      needsReview: 0, underReview: 0, awaitingApplicant: 0, conditionallyAccepted: 0,
      accepted: 0, onboarding: 0, territoryPending: 0, paymentPending: 0,
      active: 0, declined: 0, expired: 0, totalProviders: 0, totalAmbassadors: 0,
    };
    return {
      props: {
        stats: { totalUsers: 0, activeMembers: 0, activeProducts: 0, newThisWeek: 0, newLastWeek: 0 },
        needs: EMPTY_NEEDS,
        bookSales: { monthCents: 0, orders: 0 },
        recentUsers: [],
        funnel: emptyFunnel,
        conversion: { totalSubmitted: 0, totalAccepted: 0, totalPaid: 0, totalActive: 0, avgDaysToReview: null },
        activation: { activeProviders: 0, activeAmbassadors: 0, providersWithAffiliate: 0, ambassadorsWithAffiliate: 0, ambassadorsWithTerritory: 0, totalActiveAffiliates: 0 },
        emailHealth: { failureCount24h: 0, lastFailure: null, showBanner: false },
        affiliatesByState: {},
        loadedAt: new Date().toISOString(),
        workspace,
        membershipTrend,
      },
    };
  }
};

export default AdminDashboard;
