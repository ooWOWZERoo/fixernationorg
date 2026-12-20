// Plain-language insights for the admin Brain Builder badges list. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface TbBadgeInsightInput {
  // Active badges that no member has earned yet.
  activeNeverEarned: number;
}

export function tbBadgeInsights(i: TbBadgeInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.activeNeverEarned > 0) {
    out.push({
      id: "tb-badges-never-earned",
      tone: "watch",
      text: `${plural(i.activeNeverEarned, "active badge has", "active badges have")} never been earned. Check the goal is reachable, or turn the badge off if it is no longer needed.`,
      href: "/admin/tune-your-brain/badges?earned=none",
      linkLabel: "Show them",
    });
  }
  return out;
}
