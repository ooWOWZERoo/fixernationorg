// Summary cards and insights for the admin issue topics list. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface IssueTopicInput {
  id: string;
  title: string;
  active: boolean;
  recommendations: number;
  loggedByMembers: number;
}

export interface IssueTopicsSummary {
  topicCount: number;
  activeTopics: number;
  totalLogged: number;
  top: { title: string; logged: number } | null;
  // Active topics with no recommendations, most-logged first.
  noRecs: { id: string; title: string; logged: number }[];
}

export function summarizeIssueTopics(topics: IssueTopicInput[]): IssueTopicsSummary {
  let top: IssueTopicsSummary["top"] = null;
  for (const t of topics) {
    if (t.loggedByMembers > 0 && (!top || t.loggedByMembers > top.logged)) top = { title: t.title, logged: t.loggedByMembers };
  }
  return {
    topicCount: topics.length,
    activeTopics: topics.filter((t) => t.active).length,
    totalLogged: topics.reduce((n, t) => n + t.loggedByMembers, 0),
    top,
    noRecs: topics
      .filter((t) => t.active && t.recommendations === 0)
      .map((t) => ({ id: t.id, title: t.title, logged: t.loggedByMembers }))
      .sort((a, b) => b.logged - a.logged),
  };
}

export function issueTopicsTiles(s: IssueTopicsSummary): StatTileData[] {
  if (s.topicCount === 0) return [];
  const tiles: StatTileData[] = [
    { label: "Logged by members", value: s.totalLogged, hint: `across ${plural(s.topicCount, "topic")}` },
  ];
  if (s.top) tiles.push({ label: "Top topic", value: s.top.title, hint: `logged ${plural(s.top.logged, "time")}` });
  tiles.push({
    label: "No recommendations",
    value: s.noRecs.length,
    hint: s.noRecs.length > 0 ? "active topics with nothing to suggest" : "every active topic has some",
    tone: s.noRecs.length > 0 ? "watch" : undefined,
  });
  tiles.push({ label: "Active topics", value: s.activeTopics, hint: `${s.topicCount - s.activeTopics} inactive` });
  return tiles;
}

export function issueTopicsInsights(s: IssueTopicsSummary): InsightData[] {
  const n = s.noRecs.length;
  if (n === 0) return [];
  const first = s.noRecs[0];
  const logged = first.logged > 0 ? `, and members have logged it ${plural(first.logged, "time")}` : "";
  return [
    {
      id: "topics-without-recs",
      tone: "watch",
      text:
        n === 1
          ? `"${first.title}" has no recommendations yet${logged}. Add some so members get a next step.`
          : `${n} active topics have no recommendations yet. "${first.title}" is the one members log most${first.logged > 0 ? ` (${plural(first.logged, "time")})` : ""}.`,
      href: `/admin/issue-topics/${first.id}`,
      linkLabel: "Add recommendations",
    },
  ];
}
