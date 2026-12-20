// Summary tiles, hero line and plain-language insights for /admin/groups.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface GroupInput {
  id: string;
  name: string;
  slug: string;
  memberCount: number;
  postCount: number;
  pendingRequests: number;
}

export interface GroupsSummary {
  totalGroups: number;
  totalMembers: number;
  groupsWithoutPosts: number;
  pendingRequests: number;
  groupsWithPending: number;
  firstPendingGroupId: string | null;
  firstEmptyGroup: { name: string; slug: string } | null;
}

export function summarizeGroups(groups: GroupInput[]): GroupsSummary {
  const withPending = groups.filter((g) => g.pendingRequests > 0);
  const empty = groups.filter((g) => g.postCount === 0);
  return {
    totalGroups: groups.length,
    totalMembers: groups.reduce((sum, g) => sum + g.memberCount, 0),
    groupsWithoutPosts: empty.length,
    pendingRequests: groups.reduce((sum, g) => sum + g.pendingRequests, 0),
    groupsWithPending: withPending.length,
    firstPendingGroupId: withPending[0]?.id ?? null,
    firstEmptyGroup: empty[0] ? { name: empty[0].name, slug: empty[0].slug } : null,
  };
}

export function groupsHero(s: GroupsSummary): { line: string; href: string; linkLabel: string; needsAction: boolean } {
  if (s.pendingRequests > 0 && s.firstPendingGroupId) {
    return {
      line: `${plural(s.pendingRequests, "person is", "people are")} waiting to join, across ${plural(s.groupsWithPending, "group")}.`,
      href: `/admin/groups/${s.firstPendingGroupId}/requests`,
      linkLabel: "Review join requests",
      needsAction: true,
    };
  }
  return {
    line: "Nobody is waiting to join a group.",
    href: "/admin/groups/new",
    linkLabel: "Create a group",
    needsAction: false,
  };
}

export function groupsTiles(s: GroupsSummary): StatTileData[] {
  return [
    { label: "Groups", value: s.totalGroups },
    {
      label: "Groups with no posts",
      value: s.groupsWithoutPosts,
      hint: s.groupsWithoutPosts > 0 ? "Nothing posted yet" : "Every group has a post",
      tone: s.groupsWithoutPosts > 0 ? "watch" : undefined,
    },
    { label: "Total members", value: s.totalMembers, hint: "Counted once for each group" },
  ];
}

export function groupsInsights(s: GroupsSummary): InsightData[] {
  const out: InsightData[] = [];

  if (s.pendingRequests > 0 && s.firstPendingGroupId) {
    out.push({
      id: "pending-join-requests",
      tone: "action",
      text: `${plural(s.pendingRequests, "join request is", "join requests are")} waiting on a decision, across ${plural(s.groupsWithPending, "group")}.`,
      href: `/admin/groups/${s.firstPendingGroupId}/requests`,
      linkLabel: "Review join requests",
    });
  }

  if (s.groupsWithoutPosts > 0 && s.firstEmptyGroup) {
    out.push({
      id: "groups-without-posts",
      tone: "watch",
      text: `${plural(s.groupsWithoutPosts, "group has", "groups have")} no posts yet.`,
      href: `/network/groups/${s.firstEmptyGroup.slug}`,
      linkLabel: `Open ${s.firstEmptyGroup.name}`,
    });
  }

  return out;
}
