// Summary cards and insights for the admin loyalty points page. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface LoyaltySummary {
  pointsLast30Days: number;
  topEarner: { name: string; points: number } | null;
  membersWithPoints: number;
  totalMembers: number;
  // Average among members who have at least one point; null when nobody does.
  averagePerMember: number | null;
}

export function loyaltyTiles(s: LoyaltySummary): StatTileData[] {
  if (s.totalMembers <= 0) return [];
  const without = Math.max(0, s.totalMembers - s.membersWithPoints);
  const tiles: StatTileData[] = [
    { label: "Points, last 30 days", value: s.pointsLast30Days, hint: "issued across all members" },
  ];
  if (s.topEarner && s.topEarner.points > 0) {
    tiles.push({
      label: "Top earner",
      value: s.topEarner.name,
      hint: `${s.topEarner.points.toLocaleString()} pts in total`,
    });
  }
  tiles.push({
    label: "Members with points",
    value: `${s.membersWithPoints.toLocaleString()} of ${s.totalMembers.toLocaleString()}`,
    hint: without > 0 ? `${without.toLocaleString()} still at zero` : "everyone has earned some",
  });
  if (s.averagePerMember !== null) {
    tiles.push({
      label: "Average points",
      value: s.averagePerMember,
      hint: "per member who has points",
    });
  }
  return tiles;
}

export function loyaltyInsights(s: LoyaltySummary): InsightData[] {
  const zero = s.totalMembers - s.membersWithPoints;
  if (zero <= 0) return [];
  return [
    {
      id: "members-with-zero-points",
      tone: "watch",
      text: `${plural(zero, "member")} ${zero === 1 ? "hasn't" : "haven't"} earned any points yet.`,
      href: "/admin/users",
      linkLabel: "See members",
    },
  ];
}
