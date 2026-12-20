// Summary numbers and plain-language insights for the admin Territories page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { pctOf, plural } from "@/lib/admin-stats";

export interface TerritoryLike {
  status: string;
  state: string | null;
  activeAssignments: number;
}

export interface TerritorySummary {
  activeTotal: number;
  covered: number;
  uncovered: number;
  coverage: string;
  // States that have active territories but none with an active ambassador.
  statesUncovered: number;
}

export function summarizeTerritories(list: TerritoryLike[]): TerritorySummary {
  const active = list.filter((t) => t.status === "ACTIVE");
  const covered = active.filter((t) => t.activeAssignments > 0).length;
  const stateHasCover = new Map<string, boolean>();
  for (const t of active) {
    if (!t.state) continue;
    stateHasCover.set(t.state, (stateHasCover.get(t.state) ?? false) || t.activeAssignments > 0);
  }
  let statesUncovered = 0;
  stateHasCover.forEach((has) => {
    if (!has) statesUncovered++;
  });
  return {
    activeTotal: active.length,
    covered,
    uncovered: active.length - covered,
    coverage: pctOf(covered, active.length),
    statesUncovered,
  };
}

export function territoryInsights(s: TerritorySummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.uncovered > 0) {
    out.push({
      id: "territories-uncovered",
      tone: "watch",
      text: `${plural(s.uncovered, "active territory has", "active territories have")} no active ambassador. Look for applicants to fill ${s.uncovered === 1 ? "it" : "them"}.`,
      href: "/admin/applications",
      linkLabel: "Review applications",
    });
  }
  return out;
}
