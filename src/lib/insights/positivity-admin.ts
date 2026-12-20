// Summary cards and insights for the admin Positivity Boost library. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { ageLabel, daysSince, plural } from "@/lib/admin-stats";

export interface PositivityInput {
  id: string;
  status: string;
  validationStatus: string;
  displayCount: number;
  lastDisplayedAt: string | null;
}

export interface PositivitySummary {
  total: number;
  active: number;
  failedValidation: number;
  firstFailedId: string | null;
  totalShown: number;
  // Messages members can actually see: active and passed validation.
  inRotation: number;
  neverShown: number;
  // Days since the quietest in-rotation message that has been shown at least once.
  leastRecentDays: number | null;
}

export function summarizePositivity(boosts: PositivityInput[], now: number = Date.now()): PositivitySummary {
  const failed = boosts.filter((b) => b.validationStatus === "FAILED");
  const rotation = boosts.filter((b) => b.status === "ACTIVE" && b.validationStatus === "PASSED");
  const shown = rotation.filter((b) => b.lastDisplayedAt);
  const leastRecentDays = shown.reduce<number | null>((max, b) => {
    const d = daysSince(b.lastDisplayedAt, now);
    return d !== null && (max === null || d > max) ? d : max;
  }, null);
  return {
    total: boosts.length,
    active: boosts.filter((b) => b.status === "ACTIVE").length,
    failedValidation: failed.length,
    firstFailedId: failed[0]?.id ?? null,
    totalShown: boosts.reduce((n, b) => n + b.displayCount, 0),
    inRotation: rotation.length,
    neverShown: rotation.length - shown.length,
    leastRecentDays,
  };
}

export function positivityTiles(s: PositivitySummary): StatTileData[] {
  if (s.total === 0) return [];
  const tiles: StatTileData[] = [
    { label: "Active", value: s.active, hint: `of ${plural(s.total, "message")} in the library` },
    {
      label: "Failed validation",
      value: s.failedValidation,
      hint: s.failedValidation > 0 ? "members can't see these" : undefined,
      tone: s.failedValidation > 0 ? "action" : undefined,
    },
    { label: "Times shown", value: s.totalShown, hint: "across all messages" },
  ];
  if (s.neverShown > 0) {
    tiles.push({ label: "Least recently shown", value: "Never", hint: `${s.neverShown} active ${s.neverShown === 1 ? "message hasn't" : "messages haven't"} been shown` });
  } else if (s.leastRecentDays !== null) {
    tiles.push({ label: "Least recently shown", value: ageLabel(s.leastRecentDays), hint: "since the quietest active message ran" });
  }
  return tiles;
}

export function positivityInsights(s: PositivitySummary): InsightData[] {
  if (s.failedValidation <= 0 || !s.firstFailedId) return [];
  const n = s.failedValidation;
  return [
    {
      id: "failed-validation",
      tone: "action",
      text: `${plural(n, "message")} failed validation, so members won't see ${n === 1 ? "it" : "them"}. Edit or reject ${n === 1 ? "it" : "them"}.`,
      href: `/admin/positivity-boosts/${s.firstFailedId}`,
      linkLabel: n === 1 ? "Open it" : "Open the first",
    },
  ];
}
