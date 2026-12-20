// Summary tiles and plain-language insights for /admin/territory-requests.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";
import { agoLabel } from "./queue-common";

export interface TerritorySummary {
  pending: number;
  oldestPendingDays: number | null;
  approvedThisMonth: number;
  rejectedThisMonth: number;
}

export const EMPTY_TERRITORY_SUMMARY: TerritorySummary = {
  pending: 0,
  oldestPendingDays: null,
  approvedThisMonth: 0,
  rejectedThisMonth: 0,
};

export function territoryTiles(s: TerritorySummary): StatTileData[] {
  return [
    {
      label: "Pending",
      value: s.pending,
      hint: s.pending > 0 ? "Waiting on a decision" : "Nothing waiting",
      tone: s.pending > 0 ? "action" : undefined,
      href: s.pending > 0 ? "/admin/territory-requests" : undefined,
    },
    {
      label: "Oldest pending",
      value: s.oldestPendingDays === null ? "—" : s.oldestPendingDays === 0 ? "Today" : `${s.oldestPendingDays}d`,
      hint: s.oldestPendingDays === null ? "No pending requests" : "Since it was asked",
    },
    { label: "Approved this month", value: s.approvedThisMonth },
    { label: "Rejected this month", value: s.rejectedThisMonth },
  ];
}

export function territoryInsights(s: TerritorySummary): InsightData[] {
  if (s.pending <= 0) return [];
  const oldest = s.oldestPendingDays !== null ? ` The oldest was asked ${agoLabel(s.oldestPendingDays)}.` : "";
  return [
    {
      id: "pending-territory-requests",
      tone: "action",
      text: `${plural(s.pending, "territory request is", "territory requests are")} waiting on a decision.${oldest}`,
      href: "/admin/territory-requests",
      linkLabel: "Review pending requests",
    },
  ];
}
