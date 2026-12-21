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
import { tbContentInsights } from "@/lib/insights/tune-your-brain-content";
import { TB_GAME_REGISTRY, CORE_GAME_KEYS } from "@/lib/tuneBrain/registry";
import type { NextPageWithLayout } from "@/types/next";

interface ContentRow {
  id: string;
  gameKey: string;
  category: string | null;
  difficulty: number | null;
  prompt: string;
  status: string;
  validationStatus: string;
  optionCount: number;
  sessionCount: number;
  updatedAt: string;
}

interface ContentSummary {
  total: number;
  active: number;
  drafts: number;
  validationFailed: number;
  validationPending: number;
  // Item counts per game, most items first (label already resolved).
  byGame: { gameKey: string; count: number }[];
}

interface Props { items: ContentRow[]; summary: ContentSummary | null }

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-navy/8 text-navy dark:text-sky-300",
  ACTIVE: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  INACTIVE: "bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300",
  REJECTED: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
};

const STATUSES = ["ALL", "DRAFT", "ACTIVE", "INACTIVE", "REJECTED"];

const AdminTuneBrainContentPage: NextPageWithLayout<Props> = ({ items: initial, summary }) => {
  const router = useRouter();
  const [items] = useState(initial);
  // The "Show failed items" insight link opens the list on failed validation only.
  const [failedOnly, setFailedOnly] = useState(router.query.validation === "FAILED");
  useEffect(() => {
    if (router.query.validation === "FAILED") setFailedOnly(true);
  }, [router.query.validation]);
  const [gameFilter, setGameFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [q, setQ] = useState("");

  const visible = items.filter((i) => {
    if (gameFilter !== "ALL" && i.gameKey !== gameFilter) return false;
    if (statusFilter !== "ALL" && i.status !== statusFilter) return false;
    if (failedOnly && i.validationStatus !== "FAILED") return false;
    if (q && !i.prompt.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });

  return (
    <>
      <Head><title>Brain Builder — Admin</title></Head>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-display font-normal text-navy dark:text-sky-300">Brain Builder</h1>
          <p className="mt-1 text-sm text-ink-soft dark:text-slate-300">{items.length} content item{items.length !== 1 ? "s" : ""} across {CORE_GAME_KEYS.length} games.</p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/tune-your-brain/badges"
            className="rounded-xl border border-navy/15 px-4 py-2 text-sm font-medium text-navy no-underline hover:bg-cream-panel dark:border-slate-700 dark:text-sky-300 dark:hover:bg-slate-700"
          >
            Badges
          </Link>
          <Link
            href="/admin/tune-your-brain/users"
            className="rounded-xl border border-navy/15 px-4 py-2 text-sm font-medium text-navy no-underline hover:bg-cream-panel dark:border-slate-700 dark:text-sky-300 dark:hover:bg-slate-700"
          >
            Member progress &amp; resets
          </Link>
          <Link
            href="/admin/tune-your-brain/content/new"
            className="rounded-xl bg-amber px-4 py-2 text-sm font-bold text-navy-dark no-underline hover:bg-amber-dark"
          >
            + New content
          </Link>
        </div>
      </div>

      {summary && summary.total > 0 && (
        <>
          <InsightPanel insights={tbContentInsights({ validationFailed: summary.validationFailed })} />
          <StatStrip
            tiles={[
              {
                label: "Active items",
                value: summary.active,
                hint: summary.byGame[0]
                  ? `Most items: ${TB_GAME_REGISTRY[summary.byGame[0].gameKey]?.label ?? summary.byGame[0].gameKey} (${summary.byGame[0].count})`
                  : undefined,
              },
              { label: "Drafts", value: summary.drafts, hint: "Not live yet" },
              {
                label: "Failed validation",
                value: summary.validationFailed,
                hint: summary.validationFailed > 0 ? "Fix the wording and save again" : "Nothing to fix",
                tone: summary.validationFailed > 0 ? "action" : undefined,
              },
              {
                label: "Validation pending",
                value: summary.validationPending,
                hint: "Not checked yet",
                tone: summary.validationPending > 0 ? "watch" : undefined,
              },
            ]}
          />
        </>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <label htmlFor="tb-content-game-filter" className="sr-only">
          Filter by game
        </label>
        <select
          id="tb-content-game-filter"
          value={gameFilter}
          onChange={(e) => setGameFilter(e.target.value)}
          className="rounded-lg border border-navy/15 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
        >
          <option value="ALL">All games</option>
          {CORE_GAME_KEYS.map((k) => (
            <option key={k} value={k}>{TB_GAME_REGISTRY[k].label}</option>
          ))}
        </select>
        <div className="flex gap-1.5">
          {STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide transition-colors ${
                statusFilter === s ? "bg-navy text-white dark:bg-sky-700" : "border border-navy/15 text-ink-soft hover:bg-cream-panel dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              {s === "ALL" ? "All" : s.charAt(0) + s.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
        {failedOnly && (
          <button
            type="button"
            onClick={() => setFailedOnly(false)}
            className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-slate-700"
          >
            Failed validation only ✕ Clear
          </button>
        )}
        <label htmlFor="tb-content-search" className="sr-only">
          Search prompts
        </label>
        <input
          id="tb-content-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search prompts…"
          className="ml-auto w-60 rounded-lg border border-navy/15 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy/30 dark:border-slate-700 dark:focus:ring-sky-400/40"
        />
      </div>

      {visible.length === 0 ? (
        <div className="rounded-2xl border border-navy/8 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm text-ink-soft dark:text-slate-300">
            {items.length === 0 ? "No content yet. Create some to get started." : "No content matches your filters."}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
              <thead className="bg-slate-50 dark:bg-slate-900">
                <tr>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Prompt</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Game</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Category</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Difficulty</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Status</th>
                  <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Validation</th>
                  <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                {visible.map((i) => (
                  <tr key={i.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="max-w-md px-4 py-3">
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">{i.prompt}</p>
                      {i.sessionCount > 0 && <span className="text-xs text-ink-soft dark:text-slate-300">{i.sessionCount} play{i.sessionCount !== 1 ? "s" : ""}</span>}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{TB_GAME_REGISTRY[i.gameKey]?.label ?? i.gameKey}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{i.category ?? "—"}</td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">{i.difficulty ?? "—"}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-bold ${STATUS_STYLES[i.status] ?? STATUS_STYLES.DRAFT}`}>
                        {i.status.charAt(0) + i.status.slice(1).toLowerCase()}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-500 dark:text-slate-400">
                      {i.validationStatus === "PASSED" ? (
                        <span className="text-green-700 dark:text-green-400">Passed</span>
                      ) : i.validationStatus === "FAILED" ? (
                        <span className="text-red-600 dark:text-red-300">Failed</span>
                      ) : (
                        <span className="text-slate-500 dark:text-slate-400">Pending</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link href={`/admin/tune-your-brain/content/${i.id}`} className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200">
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

AdminTuneBrainContentPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.adminRole || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(ctx.resolvedUrl)}`, permanent: false } };
  }

  const items = await db.tbContentItem.findMany({
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { options: true, sessions: true } } },
  });

  let summary: ContentSummary | null = null;
  try {
    const byGameMap = new Map<string, number>();
    for (const i of items) byGameMap.set(i.gameKey, (byGameMap.get(i.gameKey) ?? 0) + 1);
    summary = {
      total: items.length,
      active: items.filter((i) => i.status === "ACTIVE").length,
      drafts: items.filter((i) => i.status === "DRAFT").length,
      validationFailed: items.filter((i) => i.validationStatus === "FAILED").length,
      validationPending: items.filter((i) => i.validationStatus === "PENDING").length,
      byGame: [...byGameMap.entries()]
        .map(([gameKey, count]) => ({ gameKey, count }))
        .sort((a, b) => b.count - a.count),
    };
  } catch {
    summary = null;
  }

  return {
    props: {
      summary,
      items: items.map((i) => ({
        id: i.id,
        gameKey: i.gameKey,
        category: i.category,
        difficulty: i.difficulty,
        prompt: i.prompt,
        status: i.status,
        validationStatus: i.validationStatus,
        optionCount: i._count.options,
        sessionCount: i._count.sessions,
        updatedAt: i.updatedAt.toISOString(),
      })),
    },
  };
};

export default AdminTuneBrainContentPage;
