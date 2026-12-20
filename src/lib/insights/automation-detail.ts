// Summary strip rules for the admin automation detail page. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export function automationInsights(journeyId: string, failed: number): InsightData[] {
  if (failed <= 0) return [];
  return [
    {
      id: "automation-failed-enrollments",
      tone: "action",
      text: `${plural(failed, "enrollment has", "enrollments have")} failed on this journey. Open the failed ones, check the emails and steps, then fix the cause.`,
      href: `/admin/automations/${journeyId}?tab=enrollments&status=FAILED`,
      linkLabel: "Show failed enrollments",
    },
  ];
}
