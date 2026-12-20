// Plain-language insights for the admin Brain Builder content list. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface TbContentInsightInput {
  validationFailed: number;
}

export function tbContentInsights(i: TbContentInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.validationFailed > 0) {
    out.push({
      id: "tb-content-validation-failed",
      tone: "action",
      text: `${plural(i.validationFailed, "content item")} failed the positivity check. Open each one, fix the wording, and save it again.`,
      href: "/admin/tune-your-brain/content?validation=FAILED",
      linkLabel: "Show failed items",
    });
  }
  return out;
}
