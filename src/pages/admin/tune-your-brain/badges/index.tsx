import Head from "next/head";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatStrip, InsightPanel } from "@/components/dashboard/parts";
import { tbBadgeInsights } from "@/lib/insights/tune-your-brain-badges";
import { BadgeFrame } from "@/components/tuneBrain/BadgeFrame";
import { TB_GAME_REGISTRY } from "@/lib/tuneBrain/registry";
import type { NextPageWithLayout } from "@/types/next";

interface BadgeRow {
  id: string;
  key: string;
  gameKey: string | null;
  name: string;
  tier: string | null;
  iconKey: string;
  sortOrder: number;
  pointsReward: number;
  isActive: boolean;
  earnedCount: number;
}

interface BadgeSummary {
  total: number;
  neverEarned: number;
  activeNeverEarned: number;
  inactive: number;
  mostEarned: { name: string; count: number } | null;
}

interface Props { badges: BadgeRow[]; summary: BadgeSummary | null }

const AdminTuneBrainBadgesPage: NextPageWithLayout<Props> = ({ badges, summary }) => {
  const router = useRouter();
  const [gameFilter, setGameFilter] = useState("ALL");
  // The "Show them" insight link opens the list on never-earned badges only.
  const [neverEarnedOnly, setNeverEarnedOnly] = useState(router.query.earned === "none");
  useEffect(() => {
    if (router.query.earned === "none") setNeverEarnedOnly(true);
  }, [router.query.earned]);

  const games = Array.from(new Set(badges.map((b) => b.gameKey).filter((g): g is string => !!g)));
  const visible = badges.filter((b) => {
    if (neverEarnedOnly && b.earnedCount > 0) return false;
    if (gameFilter === "ALL") return true;
    if (gameFilter === "CROSS_GAME") return b.gameKey === null;
    return b.gameKey === gameFilter;
  });

  return (
    <>
      <Head><title>Badges — Brain Builder — Admin</title></Head>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/admin/tune-your-brain/content" className="text-sm text-slate-500 no-underline hover:text-navy dark:text-slate-400 dark:hover:text-sky-300">
            ← Brain Builder
          </Link>
          <h1 className="mt-2 text-2xl font-display font-normal text-navy dark:text-sky-300">Badges</h1>
          <p className="mt-1 text-sm text-ink-soft dark:text-slate-300">{badges.length} badge{badges.length !== 1 ? "s" : ""} configured.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/tune-your-brain/users"
            className="rounded-xl border border-navy/15 px-4 py-2 text-sm font-medium text-navy no-underline hover:bg-cream-panel dark:border-slate-700 dark:text-sky-300 dark:hover:bg-slate-700"
          >
            Member progress &amp; resets
          </Link>
          <Link
            href="/admin/tune-your-brain/badges/new"
            className="rounded-xl bg-amber px-4 py-2 text-sm font-bold text-navy-dark no-underline hover:bg-amber-dark"
          >
            + New badge
          </Link>
        </div>
      </div>

      {summary && summary.total > 0 && (
        <>
          <InsightPanel insights={tbBadgeInsights({ activeNeverEarned: summary.activeNeverEarned })} />
          <StatStrip
            tiles={[
              { label: "Total badges", value: summary.total },
              {
                label: "Never earned",
                value: summary.neverEarned,
                hint: summary.neverEarned > 0 ? "No member has this yet" : "Every badge has been earned",
                tone: summary.activeNeverEarned > 0 ? "watch" : undefined,
              },
              {
                label: "Most earned",
                value: summary.mostEarned?.count ?? 0,
                hint: summary.mostEarned ? summary.mostEarned.name : "Nothing earned yet",
              },
              { label: "Inactive", value: summary.inactive, hint: "Switched off, not awarded" },
            ]}
          />
        </>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-1.5">
        {neverEarnedOnly && (
          <button
            type="button"
            onClick={() => setNeverEarnedOnly(false)}
            className="rounded-lg border border-amber-300 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-300 dark:hover:bg-slate-700"
          >
            Never earned only ✕ Clear
          </button>
        )}
        <button
          type="button"
          onClick={() => setGameFilter("ALL")}
          className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide transition-colors ${
            gameFilter === "ALL" ? "bg-navy text-white dark:bg-sky-700" : "border border-navy/15 text-ink-soft hover:bg-cream-panel dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
          }`}
        >
          All
        </button>
        <button
          type="button"
          onClick={() => setGameFilter("CROSS_GAME")}
          className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide transition-colors ${
            gameFilter === "CROSS_GAME" ? "bg-navy text-white dark:bg-sky-700" : "border border-navy/15 text-ink-soft hover:bg-cream-panel dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
          }`}
        >
          Cross-game
        </button>
        {games.map((g) => (
          <button
            key={g}
            type="button"
            onClick={() => setGameFilter(g)}
            className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide transition-colors ${
              gameFilter === g ? "bg-navy text-white dark:bg-sky-700" : "border border-navy/15 text-ink-soft hover:bg-cream-panel dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
            }`}
          >
            {TB_GAME_REGISTRY[g]?.label ?? g}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div className="rounded-2xl border border-navy/8 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm text-ink-soft dark:text-slate-300">No badges match this filter.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Badge</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Key</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Game</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Tier</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Points</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Earned</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Active</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {visible.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3">
                      <BadgeFrame iconKey={b.iconKey} name={b.name} tier={b.tier} state={b.isActive ? "earned" : "locked"} />
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{b.key}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{b.gameKey ? (TB_GAME_REGISTRY[b.gameKey]?.label ?? b.gameKey) : "Cross-game"}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{b.tier ?? "—"}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{b.pointsReward}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{b.earnedCount}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${b.isActive ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" : "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300"}`}>
                        {b.isActive ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link href={`/admin/tune-your-brain/badges/${b.id}`} className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200">
                        Edit
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
};

AdminTuneBrainBadgesPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.adminRole || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(ctx.resolvedUrl)}`, permanent: false } };
  }

  const badges = await db.tbBadge.findMany({
    orderBy: [{ gameKey: "asc" }, { sortOrder: "asc" }],
    include: { _count: { select: { userBadges: true } } },
  });

  let summary: BadgeSummary | null = null;
  try {
    const top = badges.reduce<(typeof badges)[number] | null>(
      (best, b) => (!best || b._count.userBadges > best._count.userBadges ? b : best),
      null,
    );
    summary = {
      total: badges.length,
      neverEarned: badges.filter((b) => b._count.userBadges === 0).length,
      activeNeverEarned: badges.filter((b) => b.isActive && b._count.userBadges === 0).length,
      inactive: badges.filter((b) => !b.isActive).length,
      mostEarned: top && top._count.userBadges > 0 ? { name: top.name, count: top._count.userBadges } : null,
    };
  } catch {
    summary = null;
  }

  return {
    props: {
      summary,
      badges: badges.map((b) => ({
        id: b.id,
        key: b.key,
        gameKey: b.gameKey,
        name: b.name,
        tier: b.tier,
        iconKey: b.iconKey,
        sortOrder: b.sortOrder,
        pointsReward: b.pointsReward,
        isActive: b.isActive,
        earnedCount: b._count.userBadges,
      })),
    },
  };
};

export default AdminTuneBrainBadgesPage;
