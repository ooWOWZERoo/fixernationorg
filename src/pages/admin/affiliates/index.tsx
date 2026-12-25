import Link from "next/link";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadNotPayable } from "@/lib/market/commission";
import { isTestEmail } from "@/lib/testContacts";
import { StatStrip, InsightPanel } from "@/components/dashboard/parts";
import { affiliateInsights, summarizeAffiliates } from "@/lib/insights/affiliates";
import { money } from "@/lib/admin-stats";
import type { NextPageWithLayout } from "@/types/next";

type AffiliateRow = {
  id: string;
  affiliateType: string;
  status: string;
  activatedAt: string | null;
  createdAt: string;
  taxOnboardingDone: boolean;
  payoutOnboardingDone: boolean;
  user: {
    id: string;
    name: string | null;
    email: string;
    ambassadorProfile: { territory: string | null; _count: { referrals: number } } | null;
  };
  application: { id: string; type: string } | null;
  _count: { promoCodes: number; ledgerEntries: number };
  totalOwed: number;
  totalPaid: number;
};

interface Props {
  affiliates: AffiliateRow[];
}

const STATUS_BADGE: Record<string, string> = {
  PENDING: "bg-amber/20 text-amber-dark dark:text-amber-200",
  ACTIVE: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  ON_HOLD: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  SUSPENDED: "bg-orange-100 text-orange-700 dark:bg-orange-900 dark:text-orange-300",
  REVOKED: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  CLOSED: "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700",
};

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending",
  ACTIVE: "Active",
  ON_HOLD: "On hold",
  SUSPENDED: "Suspended",
  REVOKED: "Revoked",
  CLOSED: "Closed",
};

const AffiliatePage: NextPageWithLayout<Props> = ({ affiliates: allAffiliates }) => {
  const [showTest, setShowTest] = useState(false);
  const affiliates = showTest ? allAffiliates : allAffiliates.filter((a) => !isTestEmail(a.user.email));
  const byStatus = (s: string) => affiliates.filter((a) => a.status === s).length;
  // Summary follows the Show test/QA toggle, so the cards always match the table.
  const summary = summarizeAffiliates(
    affiliates.map((a) => ({
      affiliateType: a.affiliateType,
      status: a.status,
      taxOnboardingDone: a.taxOnboardingDone,
      payoutOnboardingDone: a.payoutOnboardingDone,
      totalOwed: a.totalOwed,
      totalPaid: a.totalPaid,
      name: a.user.name ?? a.user.email,
      territory: a.user.ambassadorProfile?.territory ?? null,
      referrals: a.affiliateType === "AMBASSADOR" ? (a.user.ambassadorProfile?._count.referrals ?? null) : null,
    })),
  );

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Affiliates</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {affiliates.length} total &middot; {byStatus("ACTIVE")} active &middot; {byStatus("PENDING")} pending setup
          </p>
        </div>
        <label className="flex items-center gap-2 whitespace-nowrap text-sm text-slate-500 dark:text-slate-400">
          <input
            type="checkbox"
            checked={showTest}
            onChange={(e) => setShowTest(e.target.checked)}
            className="rounded border-slate-300 dark:border-slate-600"
          />
          Show test/QA
        </label>
      </div>

      {affiliates.length > 0 && (
        <>
          <InsightPanel insights={affiliateInsights(summary)} />
          <StatStrip
            tiles={[
              {
                label: "Owed",
                value: money(summary.owed),
                hint: "Approved, not yet paid",
                tone: summary.owed > 0 ? "action" : undefined,
              },
              { label: "Paid out", value: money(summary.paid), hint: "All time" },
              {
                label: "Setup incomplete",
                value: summary.setupIncomplete,
                hint: "Active or pending",
                tone: summary.setupIncomplete > 0 ? "watch" : undefined,
              },
              {
                label: "No territory",
                value: summary.activeNoTerritory,
                hint: "Active ambassadors",
                tone: summary.activeNoTerritory > 0 ? "watch" : undefined,
              },
              {
                label: "Top referrer",
                value: summary.topReferrer ? summary.topReferrer.referrals : "None yet",
                hint: summary.topReferrer ? `${summary.topReferrer.name}, referrals` : "No referrals recorded",
              },
            ]}
          />
        </>
      )}

      {affiliates.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white py-16 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">No affiliates yet.</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Affiliates are provisioned automatically when ambassador applications are accepted.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Affiliate</th>
                <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 md:table-cell dark:text-slate-400">Type</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 lg:table-cell dark:text-slate-400">Territory</th>
                <th className="hidden px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Referrals</th>
                <th className="hidden px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 lg:table-cell dark:text-slate-400">Owed</th>
                <th className="hidden px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 lg:table-cell dark:text-slate-400">Paid out</th>
                <th className="hidden px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Setup</th>
                <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {affiliates.map((a) => {
                const setupDone = a.taxOnboardingDone && a.payoutOnboardingDone;
                const setupPartial = a.taxOnboardingDone || a.payoutOnboardingDone;
                return (
                  <tr key={a.id} className="hover:bg-slate-50 transition-colors dark:hover:bg-slate-700">
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{a.user.name ?? a.user.email}</p>
                      <p className="text-xs text-slate-500 mt-0.5 dark:text-slate-400">{a.user.email}</p>
                    </td>
                    <td className="hidden px-4 py-3.5 text-slate-600 md:table-cell dark:text-slate-300">
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${a.affiliateType === "AMBASSADOR" ? "bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300" : "bg-navy/10 text-navy dark:text-sky-300"}`}>
                        {a.affiliateType}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[a.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                        {STATUS_LABEL[a.status] ?? a.status}
                      </span>
                    </td>
                    <td className="hidden px-4 py-3.5 text-slate-600 lg:table-cell dark:text-slate-300">
                      {a.user.ambassadorProfile?.territory ?? <span className="text-slate-300">—</span>}
                    </td>
                    <td className="hidden px-4 py-3.5 text-right text-slate-600 sm:table-cell dark:text-slate-300">
                      {a.affiliateType === "AMBASSADOR" && a.user.ambassadorProfile
                        ? a.user.ambassadorProfile._count.referrals
                        : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="hidden px-4 py-3.5 text-right font-semibold text-amber-700 lg:table-cell dark:text-amber-300">
                      {a.totalOwed > 0
                        ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(a.totalOwed)
                        : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="hidden px-4 py-3.5 text-right text-slate-600 lg:table-cell dark:text-slate-300">
                      {a.totalPaid > 0
                        ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(a.totalPaid)
                        : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="hidden px-4 py-3.5 sm:table-cell">
                      {setupDone ? (
                        <span className="text-xs font-semibold text-green-600 dark:text-green-400">Complete</span>
                      ) : setupPartial ? (
                        <span className="text-xs font-semibold text-amber-600 dark:text-amber-300">Partial</span>
                      ) : (
                        <span className="text-xs text-slate-500 dark:text-slate-400">Not started</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <Link
                        href={`/admin/affiliates/${a.id}`}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Manage
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
};

AffiliatePage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return {
      redirect: {
        destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`,
        permanent: false,
      },
    };
  }

  // Simulated and test sellers' sales aren't owed to anyone. The payout queue leaves them out too.
  const notPayable = await loadNotPayable(db);
  const [affiliates, paidTotals, owedTotals] = await Promise.all([
    db.affiliateAssignment.findMany({
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            ambassadorProfile: {
              select: {
                territory: true,
                _count: { select: { referrals: true } },
              },
            },
          },
        },
        application: { select: { id: true, type: true } },
        _count: { select: { promoCodes: true, ledgerEntries: true } },
      },
      orderBy: { createdAt: "desc" },
    }),
    db.commissionLedger.groupBy({
      by: ["affiliateId"],
      where: { status: "PAID" },
      _sum: { commissionAmount: true },
    }),
    // "Owed" = APPROVED only, matching exactly what the "mark as paid" action
    // operates on (PENDING/ON_HOLD haven't cleared review yet, so they're not
    // counted as a confirmed balance due).
    db.commissionLedger.groupBy({
      by: ["affiliateId"],
      where: { status: "APPROVED", id: { notIn: [...notPayable.keys()] } },
      _sum: { commissionAmount: true },
    }),
  ]);

  const owedMap = new Map(
    owedTotals.map((o) => [o.affiliateId, parseFloat(String(o._sum.commissionAmount ?? 0))])
  );

  const paidMap = new Map(
    paidTotals.map((p) => [p.affiliateId, parseFloat(String(p._sum.commissionAmount ?? 0))])
  );

  const rows = affiliates.map((a) => ({
    ...a,
    totalOwed: owedMap.get(a.id) ?? 0,
    totalPaid: paidMap.get(a.id) ?? 0,
  }));

  return {
    props: { affiliates: JSON.parse(JSON.stringify(rows)) },
  };
};

export default AffiliatePage;
