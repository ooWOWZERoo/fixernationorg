import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { HeroCard, InsightPanel, StatStrip } from "@/components/dashboard/parts";
import { groupsHero, groupsInsights, groupsTiles, summarizeGroups } from "@/lib/insights/groups";

type GroupRow = {
  id: string;
  name: string;
  slug: string;
  visibility: string;
  autoMember: boolean;
  autoAmbassador: boolean;
  autoProvider: boolean;
  autoAffiliate: boolean;
  memberCount: number;
  postCount: number;
  pendingRequests: number;
  createdAt: string;
};

interface Props {
  groups: GroupRow[];
}

const VISIBILITY_LABEL: Record<string, string> = { PUBLIC: "Public", PRIVATE: "Private" };

function autoJoinLabel(g: Pick<GroupRow, "autoMember" | "autoAmbassador" | "autoProvider" | "autoAffiliate">) {
  const tags = [
    g.autoMember && "Consumers",
    g.autoAmbassador && "Brand Ambassadors",
    g.autoProvider && "Service Providers",
    g.autoAffiliate && "Affiliates",
  ].filter(Boolean) as string[];
  return tags.length ? tags.join(", ") : null;
}

const AdminGroupsPage: NextPageWithLayout<Props> = ({ groups }) => {
  const summary = summarizeGroups(groups);
  const hero = groupsHero(summary);
  return (
  <div>
    <div className="mb-6 flex items-center justify-between">
      <div>
        <h1 className="text-2xl font-display font-normal text-slate-900 dark:text-slate-100">Groups</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Manage FN Network community groups.</p>
      </div>
      <Link
        href="/admin/groups/new"
        className="inline-flex items-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy-dark transition-colors dark:bg-sky-700 dark:hover:bg-sky-800"
      >
        + New Group
      </Link>
    </div>

    {groups.length > 0 && (
      <>
        <HeroCard
          eyebrow="Join requests waiting"
          value={summary.pendingRequests}
          line={hero.line}
          href={hero.href}
          linkLabel={hero.linkLabel}
          needsAction={hero.needsAction}
        />
        <InsightPanel insights={groupsInsights(summary)} />
        <StatStrip tiles={groupsTiles(summary)} />
      </>
    )}

    {groups.length === 0 ? (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-800">
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">No groups yet.</p>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Create your first community group to get started.</p>
        <Link
          href="/admin/groups/new"
          className="mt-4 inline-flex items-center gap-1 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white no-underline hover:bg-navy-dark dark:bg-sky-700 dark:hover:bg-sky-800"
        >
          + New Group
        </Link>
      </div>
    ) : (
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 dark:divide-slate-700">
          <thead className="bg-slate-50 dark:bg-slate-900">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Name</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Type</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Visibility</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Members</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Posts</th>
              <th className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Pending</th>
              <th className="px-4 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {groups.map((g) => (
              <tr key={g.id} className="hover:bg-slate-50 dark:hover:bg-slate-700">
                <td className="px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{g.name}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{g.slug}</p>
                  </div>
                </td>
                <td className="px-4 py-3">
                  {autoJoinLabel(g) ? (
                    <span className="inline-flex rounded-full bg-navy/10 px-2.5 py-0.5 text-xs font-medium text-navy dark:text-sky-300">
                      Auto: {autoJoinLabel(g)}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-500 dark:text-slate-400">General</span>
                  )}
                </td>
                <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">{VISIBILITY_LABEL[g.visibility] ?? g.visibility}</td>
                <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">{g.memberCount}</td>
                <td className="px-4 py-3 text-sm text-slate-700 dark:text-slate-200">{g.postCount}</td>
                <td className="px-4 py-3">
                  {g.pendingRequests > 0 ? (
                    <Link
                      href={`/admin/groups/${g.id}/requests`}
                      className="inline-flex items-center gap-1 rounded-full bg-amber/20 px-2.5 py-0.5 text-xs font-semibold text-amber-dark no-underline hover:bg-amber/30 dark:text-amber-200"
                    >
                      {g.pendingRequests} pending
                    </Link>
                  ) : (
                    <span className="text-xs text-slate-500 dark:text-slate-400">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right">
                  <div className="flex items-center justify-end gap-3">
                    <Link
                      href={`/network/groups/${g.slug}`}
                      className="text-xs font-medium text-ink-soft no-underline hover:text-navy dark:text-slate-300 dark:hover:text-sky-300"
                    >
                      View
                    </Link>
                    <Link
                      href={`/admin/groups/${g.id}`}
                      className="text-sm font-medium text-navy no-underline hover:text-navy-dark dark:text-sky-300 dark:hover:text-sky-200"
                    >
                      Edit
                    </Link>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    )}
  </div>
  );
};

AdminGroupsPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }

  const groups = await db.socialGroup.findMany({
    orderBy: { createdAt: "asc" },
    include: {
      _count: { select: { members: true, posts: true } },
      requests: { where: { status: "PENDING" }, select: { id: true } },
    },
  });

  return {
    props: {
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        slug: g.slug,
        visibility: g.visibility,
        autoMember: g.autoMember,
        autoAmbassador: g.autoAmbassador,
        autoProvider: g.autoProvider,
        autoAffiliate: g.autoAffiliate,
        memberCount: g._count.members,
        postCount: g._count.posts,
        pendingRequests: g.requests.length,
        createdAt: g.createdAt.toISOString(),
      })),
    },
  };
};

export default AdminGroupsPage;
