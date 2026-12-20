// Summary cards for the admin focus areas page. Pure: no database access.
import type { StatTileData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface FocusAreaSummary {
  areaCount: number;
  activeAreas: number;
  // Distinct members who picked at least one focus area.
  membersWithFocus: number;
  top: { name: string; members: number } | null;
  // Active areas nobody has picked.
  activeUnpicked: number;
}

export function focusAreaTiles(s: FocusAreaSummary): StatTileData[] {
  if (s.areaCount === 0) return [];
  const tiles: StatTileData[] = [
    { label: "Active areas", value: s.activeAreas, hint: s.areaCount > s.activeAreas ? `${s.areaCount - s.activeAreas} inactive` : "none inactive" },
    { label: "Members with a focus", value: s.membersWithFocus, hint: "picked at least one area" },
  ];
  if (s.top) tiles.push({ label: "Most chosen", value: s.top.name, hint: plural(s.top.members, "member") });
  if (s.activeUnpicked > 0 && s.membersWithFocus > 0) {
    tiles.push({
      label: "Not picked yet",
      value: s.activeUnpicked,
      hint: `active ${s.activeUnpicked === 1 ? "area" : "areas"} no member chose`,
      tone: "watch",
    });
  }
  return tiles;
}
