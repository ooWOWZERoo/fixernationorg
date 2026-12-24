import { GetServerSideProps } from "next";
import { useRouter } from "next/router";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { StatStrip, InsightPanel } from "@/components/dashboard/parts";
import { daysAgoDate } from "@/lib/admin-stats";
import { auditInsights, SENSITIVE_AUDIT_ACTIONS } from "@/lib/insights/admin-audit";
import type { NextPageWithLayout } from "@/types/next";

const SUPER_ADMIN_ROLES = ["SUPER_ADMIN"];
const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"];

interface LogEntry {
  id: string;
  actorEmail: string | null;
  action: string;
  resource: string;
  resourceId: string | null;
  metadata: unknown;
  ip: string | null;
  createdAt: string;
}

interface AuditSummary {
  events24h: number;
  actors7d: number;
  topActor: { email: string; count: number } | null;
  sensitive7d: number;
  sensitive24h: number;
  sensitiveLabels: string[];
}

interface Props {
  summary: AuditSummary | null;
  entries: LogEntry[];
  total: number;
  category: string;
  range: string;
}

const CATEGORIES: Record<string, string[]> = {
  all: [],
  applications: ["application.approved", "application.rejected"],
  users: ["user.role_changed"],
  security: ["mfa.enabled", "mfa.disabled"],
  content: ["blog.created", "blog.deleted", "resource.created", "resource.deleted", "morning_boost.created", "morning_boost.deleted"],
  groups: ["group.created", "group.deleted", "group_request.approved", "group_request.rejected"],
  tunebrain: ["tunebrain.single_game_reset", "tunebrain.full_reset", "tunebrain.badge_reset", "tunebrain.goal_reset"],
};

const ACTION_LABELS: Record<string, { label: string; color: string }> = {
  "application.approved":      { label: "Application approved",   color: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" },
  "application.rejected":      { label: "Application rejected",   color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "user.role_changed":         { label: "Role changed",           color: "bg-navy/10 text-navy dark:text-sky-300" },
  "mfa.enabled":               { label: "MFA enabled",            color: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" },
  "mfa.disabled":              { label: "MFA disabled",           color: "bg-amber-100 text-amber-800 dark:text-amber-300" },
  "blog.created":              { label: "Insights post created",      color: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
  "blog.deleted":              { label: "Insights post deleted",      color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "resource.created":          { label: "Resource created",       color: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
  "resource.deleted":          { label: "Resource deleted",       color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "morning_boost.created":     { label: "Morning Boost created",  color: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
  "morning_boost.deleted":     { label: "Morning Boost deleted",  color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "group.created":             { label: "Group created",          color: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
  "group.deleted":             { label: "Group deleted",          color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "group_request.approved":    { label: "Join request approved",  color: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" },
  "group_request.rejected":    { label: "Join request rejected",  color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "tunebrain.single_game_reset": { label: "Brain Builder: single-game reset", color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "tunebrain.full_reset":        { label: "Brain Builder: full reset",        color: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200" },
  "tunebrain.badge_reset":       { label: "Brain Builder: badge removed",     color: "bg-amber-100 text-amber-800 dark:text-amber-300" },
  "tunebrain.goal_reset":        { label: "Brain Builder: goal reset",        color: "bg-amber-100 text-amber-800 dark:text-amber-300" },
};

function actionDisplay(action: string) {
  return ACTION_LABELS[action] ?? { label: action, color: "bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200" };
}

function metaSummary(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object") return "";
  const m = metadata as Record<string, unknown>;
  const parts: string[] = [];
  if (m.from && m.to) parts.push(`${m.from} → ${m.to}`);
  if (m.type) parts.push(String(m.type));
  if (m.applicantEmail) parts.push(String(m.applicantEmail));
  if (m.targetEmail) parts.push(String(m.targetEmail));
  if (m.reviewNotes && typeof m.reviewNotes === "string" && m.reviewNotes.length > 0) {
    parts.push(`"${m.reviewNotes.slice(0, 60)}${m.reviewNotes.length > 60 ? "…" : ""}"`);
  }
  return parts.join(" · ");
}

const AdminAuditPage: NextPageWithLayout<Props> = ({ summary, entries, total, category, range }) => {
  const router = useRouter();

  function applyFilter(key: string, value: string) {
    router.push({ pathname: "/admin/audit", query: { ...router.query, [key]: value } });
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Audit log</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Admin actions and security events, logged.</p>
      </div>

      {summary && (
        <>
          <InsightPanel
            insights={auditInsights({ sensitive24h: summary.sensitive24h, sensitiveLabels: summary.sensitiveLabels })}
          />
          <StatStrip
            tiles={[
              { label: "Events, last 24 hours", value: summary.events24h },
              { label: "Active admins", value: summary.actors7d, hint: "Distinct people, last 7 days" },
              {
                label: "Top actor",
                value: summary.topActor ? summary.topActor.count : 0,
                hint: summary.topActor ? `${summary.topActor.email}, last 7 days` : "No named actors in 7 days",
              },
              {
                label: "Sensitive actions",
                value: summary.sensitive7d,
                hint: "Last 7 days: MFA off, deletes, role changes, resets",
                tone: summary.sensitive24h > 0 ? "watch" : undefined,
              },
            ]}
          />
        </>
      )}

      {/* Filters */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <label className="mr-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide dark:text-slate-400">Category</label>
          <select
            value={category}
            onChange={(e) => applyFilter("category", e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:ring-sky-400"
          >
            <option value="all">All</option>
            <option value="applications">Applications</option>
            <option value="users">Users</option>
            <option value="security">Security</option>
            <option value="content">Content</option>
            <option value="groups">Groups</option>
            <option value="tunebrain">Brain Builder</option>
          </select>
        </div>
        <div>
          <label className="mr-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide dark:text-slate-400">Range</label>
          <select
            value={range}
            onChange={(e) => applyFilter("range", e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-navy dark:border-slate-700 dark:focus:ring-sky-400"
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="all">All time</option>
          </select>
        </div>
        <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">{total} {total === 1 ? "entry" : "entries"}</span>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        {entries.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
            No entries match these filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50 dark:border-slate-700 dark:bg-slate-900">
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide dark:text-slate-400">When</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide dark:text-slate-400">Actor</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide dark:text-slate-400">Action</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wide hidden lg:table-cell dark:text-slate-400">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
              {entries.map((entry) => {
                const { label, color } = actionDisplay(entry.action);
                const summary = metaSummary(entry.metadata);
                const ts = new Date(entry.createdAt);
                return (
                  <tr key={entry.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap dark:text-slate-400">
                      <span title={ts.toISOString()}>
                        {ts.toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        {" "}
                        {ts.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700 max-w-[180px] truncate dark:text-slate-200">
                      {entry.actorEmail ?? <span className="text-slate-500 italic dark:text-slate-400">system</span>}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${color}`}>
                        {label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 hidden lg:table-cell max-w-xs truncate dark:text-slate-400">
                      {summary || (
                        <span className="text-slate-300">
                          {entry.resource}{entry.resourceId ? ` · ${entry.resourceId.slice(0, 8)}` : ""}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
};

AdminAuditPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !ADMIN_ROLES.includes(session.user.adminRole)) {
    return { redirect: { destination: "/signin", permanent: false } };
  }

  const category = (context.query.category as string) || "all";
  const range = (context.query.range as string) || "30";

  const actionFilter = CATEGORIES[category] ?? [];

  const since =
    range === "all"
      ? undefined
      : new Date(Date.now() - parseInt(range) * 24 * 60 * 60 * 1000);

  const where = {
    ...(actionFilter.length > 0 ? { action: { in: actionFilter } } : {}),
    ...(since ? { createdAt: { gte: since } } : {}),
  };

  const [entries, total] = await Promise.all([
    db.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 200,
      select: {
        id: true,
        actorEmail: true,
        action: true,
        resource: true,
        resourceId: true,
        metadata: true,
        ip: true,
        createdAt: true,
      },
    }),
    db.auditLog.count({ where }),
  ]);

  // Summary numbers ignore the filters above. A failure shows no cards.
  let summary: AuditSummary | null = null;
  try {
    const day = daysAgoDate(1);
    const week = daysAgoDate(7);
    const [events24h, actorGroups, sensitive7d, sensitive24hGroups] = await Promise.all([
      db.auditLog.count({ where: { createdAt: { gte: day } } }),
      db.auditLog.groupBy({
        by: ["actorEmail"],
        where: { createdAt: { gte: week }, actorEmail: { not: null } },
        _count: { _all: true },
      }),
      db.auditLog.count({ where: { createdAt: { gte: week }, action: { in: SENSITIVE_AUDIT_ACTIONS } } }),
      db.auditLog.groupBy({
        by: ["action"],
        where: { createdAt: { gte: day }, action: { in: SENSITIVE_AUDIT_ACTIONS } },
        _count: { _all: true },
      }),
    ]);
    const top = actorGroups.reduce<(typeof actorGroups)[number] | null>(
      (best, g) => (!best || g._count._all > best._count._all ? g : best),
      null,
    );
    summary = {
      events24h,
      actors7d: actorGroups.length,
      topActor: top && top.actorEmail ? { email: top.actorEmail, count: top._count._all } : null,
      sensitive7d,
      sensitive24h: sensitive24hGroups.reduce((n, g) => n + g._count._all, 0),
      sensitiveLabels: sensitive24hGroups.map((g) => actionDisplay(g.action).label),
    };
  } catch {
    summary = null;
  }

  return {
    props: {
      summary,
      entries: JSON.parse(JSON.stringify(entries)),
      total,
      category,
      range,
    },
  };
};

export default AdminAuditPage;
