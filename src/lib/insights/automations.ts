// Plain-language insights for the admin Automation journeys page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface JourneyFailureLike {
  id: string;
  name: string;
  failedTotal: number;
}

export function automationInsights(journeys: JourneyFailureLike[]): InsightData[] {
  const failing = journeys.filter((j) => j.failedTotal > 0);
  if (failing.length === 0) return [];
  const total = failing.reduce((s, j) => s + j.failedTotal, 0);
  const worst = failing.reduce((a, b) => (b.failedTotal > a.failedTotal ? b : a));
  const where =
    failing.length === 1
      ? `in ${worst.name}`
      : `across ${plural(failing.length, "journey", "journeys")}, most in ${worst.name}`;
  return [
    {
      id: "automations-failed",
      tone: "action",
      text: `${plural(total, "enrollment has", "enrollments have")} failed ${where}. Open the journey to see which step is failing and fix it.`,
      href: `/admin/automations/${worst.id}`,
      linkLabel: "Open the journey",
    },
  ];
}
