// Summary cards and insights for the admin pathways and challenges lists. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { pctOf, plural } from "@/lib/admin-stats";

export interface EnrollmentItem {
  id: string;
  title: string;
  active: boolean;
  // Every enrolment ever made, whatever its status.
  enrollments: number;
}

// Counts of enrolments by status (ACTIVE, PAUSED, COMPLETED, WITHDRAWN).
export type EnrollmentStatusCounts = Partial<Record<"ACTIVE" | "PAUSED" | "COMPLETED" | "WITHDRAWN", number>>;

export interface EnrollmentSummary {
  itemCount: number;
  activeItems: number;
  inactiveItems: number;
  totalEnrolled: number;
  currentlyActive: number;
  completed: number;
  top: { title: string; enrollments: number } | null;
  // Active items nobody has enrolled in.
  emptyActive: { id: string; title: string }[];
}

export function summarizeEnrollment(items: EnrollmentItem[], status: EnrollmentStatusCounts): EnrollmentSummary {
  const totalEnrolled = Object.values(status).reduce<number>((n, v) => n + (v ?? 0), 0);
  let top: EnrollmentSummary["top"] = null;
  for (const i of items) {
    if (i.enrollments > 0 && (!top || i.enrollments > top.enrollments)) top = { title: i.title, enrollments: i.enrollments };
  }
  return {
    itemCount: items.length,
    activeItems: items.filter((i) => i.active).length,
    inactiveItems: items.filter((i) => !i.active).length,
    totalEnrolled,
    currentlyActive: status.ACTIVE ?? 0,
    completed: status.COMPLETED ?? 0,
    top,
    emptyActive: items.filter((i) => i.active && i.enrollments === 0).map((i) => ({ id: i.id, title: i.title })),
  };
}

interface Nouns {
  // "pathway" or "challenge"
  one: string;
  many: string;
}

export function enrollmentTiles(s: EnrollmentSummary, nouns: Nouns): StatTileData[] {
  if (s.itemCount === 0) return [];
  const tiles: StatTileData[] = [
    {
      label: "Enrolments",
      value: s.totalEnrolled,
      hint: s.totalEnrolled > 0 ? `${s.currentlyActive.toLocaleString()} in progress now` : `nobody has joined a ${nouns.one} yet`,
    },
    {
      label: `Live ${nouns.many}`,
      value: s.activeItems,
      hint: s.inactiveItems > 0 ? `${s.inactiveItems} inactive` : "none inactive",
    },
  ];
  if (s.totalEnrolled > 0) {
    tiles.push({
      label: "Completion rate",
      value: pctOf(s.completed, s.totalEnrolled),
      hint: `${s.completed.toLocaleString()} of ${s.totalEnrolled.toLocaleString()} enrolments finished`,
    });
  }
  if (s.top) {
    tiles.push({ label: "Most popular", value: s.top.title, hint: plural(s.top.enrollments, "enrolment") });
  }
  return tiles;
}

export function enrollmentInsights(s: EnrollmentSummary, nouns: Nouns, basePath: string): InsightData[] {
  const n = s.emptyActive.length;
  if (n === 0) return [];
  const first = s.emptyActive[0];
  return [
    {
      id: "live-with-no-enrolments",
      tone: "watch",
      text:
        n === 1
          ? `"${first.title}" is live but nobody has enrolled yet.`
          : `${n} live ${nouns.many} have no enrolments yet, including "${first.title}".`,
      href: `${basePath}/${first.id}`,
      linkLabel: n === 1 ? "Open it" : "Open the first",
    },
  ];
}
