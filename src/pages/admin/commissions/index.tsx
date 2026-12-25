import { useState } from "react";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { HeroCard, InsightPanel, StatStrip } from "@/components/dashboard/parts";
import { startOfMonth } from "@/lib/admin-stats";
import { MARKET_COMMISSION_SOURCE, isRefundReversal, loadNotPayable, type NotPayable } from "@/lib/market/commission";
import {
  commissionHero,
  commissionInsights,
  commissionTiles,
  PAYOUT_QUEUE_ID,
  summarizeCommissions,
  type PaidThisMonth,
} from "@/lib/insights/commissions";

type EntryRow = {
  id: string;
  status: string;
  sourceType: string;
  description: string | null;
  grossAmount: string;
  commissionAmount: string;
  currency: string;
  approvedAt: string | null;
  pendingUntil: string | null;
  createdAt: string;
  /** Added when a marketplace order was refunded. Nobody can change it by hand. */
  automatic: boolean;
  /** From a Fixer Market sale. Paying it needs a Super Admin and a payment reference. */
  market: boolean;
};

type AffiliateGroup = {
  affiliateId: string;
  affiliateType: string;
  userName: string | null;
  userEmail: string;
  applicationId: string | null;
  totalApproved: number;
  entries: EntryRow[];
};

/** Approved, but no real money is owed for it. */
type SetAsideRow = {
  id: string;
  affiliateId: string;
  affiliate: string;
  why: NotPayable;
  description: string;
  commissionAmount: string;
};

type SummaryRow = {
  status: string;
  total: number;
  count: number;
};

interface Props {
  groups: AffiliateGroup[];
  setAside: SetAsideRow[];
  summary: SummaryRow[];
  paidThisMonth: PaidThisMonth;
  loadedAt: string;
  isSuper: boolean;
}

const LEDGER_BADGE: Record<string, string> = {
  PENDING: "bg-amber/20 text-amber-dark dark:text-amber-200",
  APPROVED: "bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300",
  PAID: "bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-400",
  REVERSED: "bg-red-100 text-red-600 dark:bg-red-900 dark:text-red-300",
  ON_HOLD: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  CANCELLED: "bg-slate-100 text-slate-500 dark:text-slate-300 dark:bg-slate-700",
};

function fmt(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);
}

function withStatus(groups: AffiliateGroup[], status: (e: EntryRow) => string): AffiliateGroup[] {
  return groups
    .map((g) => {
      const entries = g.entries.map((e) => ({ ...e, status: status(e) }));
      return { ...g, entries, totalApproved: entries.filter((e) => e.status === "APPROVED").reduce((sum, e) => sum + parseFloat(e.commissionAmount), 0) };
    })
    .filter((g) => g.entries.some((e) => e.status === "APPROVED"));
}

/** What "Pay all" pays: everything approved, less refunds. Marketplace sales are left for a Super Admin. */
function payableNow(g: AffiliateGroup, isSuper: boolean) {
  const entries = g.entries.filter((e) => e.status === "APPROVED" && (isSuper || !e.market));
  return { entries, cents: entries.reduce((sum, e) => sum + Math.round(parseFloat(e.commissionAmount) * 100), 0) };
}

const CommissionsPage: NextPageWithLayout<Props> = ({ groups: initialGroups, setAside, summary, paidThisMonth, loadedAt, isSuper }) => {
  const [groups, setGroups] = useState(initialGroups);
  const [transitioning, setTransitioning] = useState<Set<string>>(new Set());
  const [batchId, setBatchId] = useState("");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);

  const totalApproved = groups.reduce((sum, g) => sum + g.totalApproved, 0);
  const approvedCount = groups.reduce((sum, g) => sum + g.entries.length, 0);

  // Counted from the entries on screen, so the cards follow as entries are paid or put on hold.
  const allApproved = groups.flatMap((g) => g.entries.filter((e) => e.status === "APPROVED"));
  const payable = summarizeCommissions(
    allApproved,
    groups.filter((g) => g.entries.some((e) => e.status === "APPROVED")).length,
    paidThisMonth,
    new Date(loadedAt).getTime()
  );
  const hero = commissionHero(payable);

  const transition = async (
    entryId: string,
    action: "pay" | "approve" | "hold" | "reverse",
    extra?: Record<string, string>
  ): Promise<boolean> => {
    setError(null);
    setTransitioning((prev) => new Set(prev).add(entryId));
    try {
      const res = await fetch(`/api/admin/commissions/${entryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, payoutBatchId: batchId.trim() || undefined, ...(action === "pay" ? { reference: reference.trim() || undefined } : {}), ...extra }),
      });
      if (res.ok) {
        const updated = await res.json();
        setGroups((prev) => withStatus(prev, (e) => (e.id === entryId ? updated.status : e.status)));
      } else {
        const failed = await res.json().catch(() => ({}));
        setError(failed.error ?? "That didn't work. Reload the page and try again.");
      }
      return res.ok;
    } catch {
      setError("We couldn't reach the site, so we don't know if that was saved. Reload the page to check.");
      return false;
    } finally {
      setTransitioning((prev) => {
        const next = new Set(prev);
        next.delete(entryId);
        return next;
      });
    }
  };

  // One request for the whole affiliate, so refunds come off this payment and are closed with it.
  const payAll = async (group: AffiliateGroup) => {
    const { entries, cents } = payableNow(group, isSuper);
    if (entries.some((e) => e.market || e.automatic) && !reference.trim()) {
      setError("Add a payment reference first. This affiliate has marketplace commission, and those payments need one.");
      return;
    }
    setError(null);
    setTransitioning((prev) => new Set([...prev, ...entries.map((e) => e.id)]));
    try {
      const res = await fetch("/api/admin/commissions/pay-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ affiliateId: group.affiliateId, expectedCents: cents, payoutBatchId: batchId.trim() || undefined, reference: reference.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return setError(data.error ?? "That didn't work. Reload the page and try again.");
      const paid = new Set<string>(data.rowIds);
      setGroups((prev) => withStatus(prev, (e) => (paid.has(e.id) ? "PAID" : e.status)));
    } catch {
      setError("We couldn't reach the site, so we don't know if that was saved. Reload the page to check.");
    } finally {
      setTransitioning((prev) => new Set([...prev].filter((id) => !entries.some((e) => e.id === id))));
    }
  };

  const hasMarket = allApproved.some((e) => e.market);

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Commission payout queue</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {approvedCount} entries ready &middot; {fmt(totalApproved)} total approved
        </p>
      </div>

      <HeroCard
        eyebrow="Payable now"
        value={payable.approvedCount}
        line={hero.line}
        href={hero.href}
        linkLabel={hero.linkLabel}
        needsAction={hero.needsAction}
      />
      <InsightPanel insights={commissionInsights(payable)} />
      <StatStrip tiles={commissionTiles(payable)} />

      {/* Summary bar */}
      {summary.length > 0 && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {summary.map((s) => (
            <div key={s.status} className="rounded-xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-800">
              <p className="text-lg font-extrabold text-slate-900 dark:text-slate-100">{fmt(s.total)}</p>
              <div className="mt-0.5 flex items-center gap-1.5">
                <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${LEDGER_BADGE[s.status] ?? "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                  {s.status}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">{s.count} entries</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Batch ID input */}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <label htmlFor="payout-batch" className="text-sm font-semibold text-slate-700 shrink-0 dark:text-slate-200">Payout batch ID</label>
        <input
          id="payout-batch"
          value={batchId}
          onChange={(e) => setBatchId(e.target.value)}
          placeholder="Optional — e.g. AUG-2026"
          className="max-w-xs rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400"
        />
        <p className="text-xs text-slate-500 dark:text-slate-400">Applied to all "Mark paid" actions below</p>
      </div>

      {hasMarket && (
        <div className="mb-5" data-testid="market-payment-reference">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="payment-reference" className="text-sm font-semibold text-slate-700 shrink-0 dark:text-slate-200">Payment reference</label>
            <input
              id="payment-reference"
              value={reference}
              maxLength={200}
              disabled={!isSuper}
              onChange={(e) => setReference(e.target.value)}
              aria-describedby="payment-reference-help"
              placeholder="Check number or transfer id"
              className="w-full max-w-xs rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy disabled:opacity-50 dark:border-slate-700 dark:focus:border-sky-400 dark:focus:ring-sky-400"
            />
          </div>
          <p id="payment-reference-help" className="mt-1.5 max-w-3xl text-xs text-slate-500 dark:text-slate-400">
            {isSuper
              ? "Marketplace commission needs this. Pay the affiliate first, then mark it as paid here. We record the payment but don't send any money."
              : "Only a Super Admin can mark marketplace commission as paid."}
          </p>
        </div>
      )}

      {error && <p role="alert" className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}

      {groups.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white py-16 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">No approved commissions to pay out.</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Entries appear here once they reach Approved status.</p>
          <Link
            href="/admin/affiliates"
            className="mt-4 inline-block text-sm font-semibold text-navy underline underline-offset-2 dark:text-sky-300"
          >
            Go to Affiliates →
          </Link>
        </div>
      ) : (
        <div id={PAYOUT_QUEUE_ID} className="space-y-6">
          {groups.map((g) => {
            const approvedEntries = g.entries.filter((e) => e.status === "APPROVED");
            if (approvedEntries.length === 0) return null;
            const now = payableNow(g, isSuper);
            const refundNeedsSuper = !isSuper && now.entries.some((e) => e.automatic);
            const cannotPay = refundNeedsSuper ? "A marketplace refund has to come off this payment, so a Super Admin has to record it" : now.cents <= 0 ? "There's nothing to pay yet" : undefined;
            return (
              <div key={g.affiliateId} className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
                {/* Affiliate header */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50 px-4 py-3 dark:border-slate-700 dark:bg-slate-900">
                  <div className="flex items-center gap-3">
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{g.userName ?? g.userEmail}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{g.userEmail}</p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${g.affiliateType === "AMBASSADOR" ? "bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300" : "bg-navy/10 text-navy dark:text-sky-300"}`}>
                      {g.affiliateType}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                      {fmt(g.totalApproved)} ready
                    </p>
                    <button
                      onClick={() => payAll(g)}
                      disabled={!!cannotPay || approvedEntries.some((e) => transitioning.has(e.id))}
                      title={cannotPay}
                      className="rounded-lg bg-navy px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy/90 disabled:opacity-40 transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
                    >
                      Pay all{now.cents > 0 && ` (${fmt(now.cents / 100)})`}
                    </button>
                    <Link
                      href={`/admin/affiliates/${g.affiliateId}`}
                      className="text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-navy dark:text-slate-400 dark:hover:text-sky-300"
                    >
                      View affiliate
                    </Link>
                  </div>
                </div>

                {/* Entries */}
                <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-slate-100 dark:border-slate-700">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Description</th>
                      <th className="hidden px-4 py-2.5 text-right text-xs font-bold uppercase tracking-wide text-slate-500 sm:table-cell dark:text-slate-400">Transaction</th>
                      <th className="px-4 py-2.5 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Commission</th>
                      <th className="hidden px-4 py-2.5 text-left text-xs font-bold uppercase tracking-wide text-slate-500 md:table-cell dark:text-slate-400">Approved</th>
                      <th className="px-4 py-2.5 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                    {approvedEntries.map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50 transition-colors dark:hover:bg-slate-700">
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900 dark:text-slate-100">{e.description ?? e.sourceType}</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{e.market ? "Marketplace sale" : e.sourceType}</p>
                        </td>
                        <td className="hidden px-4 py-3 text-right text-slate-600 sm:table-cell dark:text-slate-300">
                          {fmt(parseFloat(e.grossAmount))}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900 dark:text-slate-100">
                          {fmt(parseFloat(e.commissionAmount))}
                        </td>
                        <td className="hidden px-4 py-3 text-xs text-slate-500 md:table-cell dark:text-slate-400">
                          {e.approvedAt ? new Date(e.approvedAt).toLocaleDateString() : "—"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {e.automatic ? <span className="text-xs text-slate-500 dark:text-slate-400">Added automatically after a refund. It comes off when you use Pay all.</span> : <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => transition(e.id, "pay")}
                              disabled={transitioning.has(e.id) || (e.market && (!isSuper || !reference.trim()))}
                              title={e.market && isSuper && !reference.trim() ? "Add a payment reference first" : undefined}
                              className="rounded-lg bg-green-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-green-800 disabled:opacity-40 transition-colors"
                            >
                              {transitioning.has(e.id) ? "…" : "Mark paid"}
                            </button>
                            <button
                              onClick={() => transition(e.id, "hold")}
                              disabled={transitioning.has(e.id)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40 transition-colors dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
                            >
                              Hold
                            </button>
                          </div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {setAside.length > 0 && <SetAside rows={setAside} />}
    </div>
  );
};

function SetAside({ rows }: { rows: SetAsideRow[] }) {
  const cents = rows.reduce((sum, r) => sum + Math.round(parseFloat(r.commissionAmount) * 100), 0);
  return (
    <section aria-labelledby="set-aside-title" data-testid="commission-not-payable" className="mt-10">
      <h2 id="set-aside-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Simulated, not payable</h2>
      <p className="mb-3 mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-400">
        These come from simulated payments or test sellers, so no real money is owed. &quot;Pay all&quot; skips them and they aren&apos;t in the totals above. They add up to {fmt(cents / 100)}.
      </p>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <table className="w-full text-sm">
          <caption className="sr-only">Approved commissions that aren&apos;t payable</caption>
          <thead className="border-b border-slate-100 dark:border-slate-700">
            <tr>
              {["Affiliate", "Description", "Why"].map((h) => <th key={h} scope="col" className="px-4 py-2.5 text-left text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">{h}</th>)}
              <th scope="col" className="px-4 py-2.5 text-right text-xs font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">Commission</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-3"><Link href={`/admin/affiliates/${r.affiliateId}`} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-300">{r.affiliate}</Link></td>
                <td className="px-4 py-3 text-slate-700 dark:text-slate-200">{r.description}</td>
                <td className="px-4 py-3 text-slate-700 dark:text-slate-200">{r.why === "simulated" ? "Simulated payment" : "Test seller"}</td>
                <td className="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-200">{fmt(parseFloat(r.commissionAmount))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

CommissionsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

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

  // Load all non-terminal ledger entries for the summary + all APPROVED for the queue
  const loadPaidThisMonth = async (): Promise<PaidThisMonth> => {
    try {
      const agg = await db.commissionLedger.aggregate({
        where: { status: "PAID", paidAt: { gte: startOfMonth() } },
        _sum: { commissionAmount: true },
        _count: { _all: true },
      });
      return { amount: Number(agg._sum.commissionAmount ?? 0), count: agg._count._all };
    } catch {
      return { amount: 0, count: 0 };
    }
  };

  const [allEntries, affiliates, paidThisMonth, notPayable] = await Promise.all([
    db.commissionLedger.findMany({
      where: { status: { notIn: ["CANCELLED"] } },
      select: { id: true, status: true, commissionAmount: true },
    }),
    db.affiliateAssignment.findMany({
      select: {
        id: true,
        affiliateType: true,
        user: { select: { name: true, email: true } },
        application: { select: { id: true } },
        ledgerEntries: {
          where: { status: "APPROVED" },
          orderBy: { approvedAt: "asc" },
          select: {
            id: true,
            status: true,
            sourceType: true,
            sourceRef: true,
            description: true,
            grossAmount: true,
            commissionAmount: true,
            currency: true,
            approvedAt: true,
            pendingUntil: true,
            createdAt: true,
          },
        },
      },
    }),
    loadPaidThisMonth(),
    loadNotPayable(db),
  ]);

  // Summary across all statuses
  const summaryMap: Record<string, { total: number; count: number }> = {};
  for (const e of allEntries) {
    if (notPayable.has(e.id)) continue;
    if (!summaryMap[e.status]) summaryMap[e.status] = { total: 0, count: 0 };
    summaryMap[e.status].total += Number(e.commissionAmount);
    summaryMap[e.status].count += 1;
  }
  const STATUS_ORDER = ["APPROVED", "PENDING", "ON_HOLD", "PAID", "REVERSED"];
  const summary: SummaryRow[] = STATUS_ORDER.filter((s) => summaryMap[s]).map((s) => ({
    status: s,
    total: summaryMap[s].total,
    count: summaryMap[s].count,
  }));

  // Build affiliate groups — only those with approved entries
  const setAside: SetAsideRow[] = affiliates.flatMap((a) =>
    a.ledgerEntries.flatMap((e) => {
      const why = notPayable.get(e.id);
      return why ? [{ id: e.id, affiliateId: a.id, affiliate: a.user.name || a.user.email, why, description: e.description ?? e.sourceType, commissionAmount: String(e.commissionAmount) }] : [];
    })
  );
  const groups: AffiliateGroup[] = affiliates
    .map((a) => ({ ...a, ledgerEntries: a.ledgerEntries.filter((e) => !notPayable.has(e.id)) }))
    .filter((a) => a.ledgerEntries.length > 0)
    .map((a) => ({
      affiliateId: a.id,
      affiliateType: a.affiliateType,
      userName: a.user.name,
      userEmail: a.user.email,
      applicationId: a.application?.id ?? null,
      totalApproved: a.ledgerEntries.reduce((sum, e) => sum + Number(e.commissionAmount), 0),
      entries: a.ledgerEntries.map(({ sourceRef, ...e }) => ({
        ...e,
        market: e.sourceType === MARKET_COMMISSION_SOURCE,
        automatic: isRefundReversal({ sourceType: e.sourceType, sourceRef }),
        grossAmount: String(e.grossAmount),
        commissionAmount: String(e.commissionAmount),
        approvedAt: e.approvedAt?.toISOString() ?? null,
        pendingUntil: e.pendingUntil?.toISOString() ?? null,
        createdAt: e.createdAt.toISOString(),
      })),
    }));

  return { props: { groups, setAside, summary, paidThisMonth, loadedAt: new Date().toISOString(), isSuper: session.user.adminRole === "SUPER_ADMIN" } };
};

export default CommissionsPage;
