// Loads the four reports the growth rules read, and runs the rules. Read only.

import type { AnalyticsConfig } from "./config";
import { campaignsReport } from "./campaign-reports";
import { engagementReport } from "./engagement";
import { funnelsReport } from "./funnel-queries";
import { headlineNumbers, runRules, THRESHOLDS, type Finding, type GrowthInput, type HeadlineNumber } from "./growth-insights";
import type { LocalRange } from "./ranges";
import { overviewReport, type Db } from "./reports";

export interface GrowthReport {
  range: LocalRange;
  compareRange: LocalRange | null;
  timezone: string;
  headline: HeadlineNumber[];
  findings: Finding[];
  thresholds: typeof THRESHOLDS;
  noData: boolean;
  notes: string[];
}

export async function growthReport(
  db: Db, config: AnalyticsConfig, range: LocalRange, compareRange: LocalRange | null, now: Date,
): Promise<GrowthReport> {
  const [overview, funnels, campaigns, engagement] = await Promise.all([
    overviewReport(db, config, range, compareRange, {}, now),
    funnelsReport(db, config, range, compareRange, {}, now),
    campaignsReport(db, config, range, compareRange, {}, now),
    engagementReport(db, config, range, compareRange, now),
  ]);
  const input: GrowthInput = { range, compareRange, overview, funnels, campaigns, engagement };
  const findings = runRules(input);
  const notes = [
    "These findings are written by fixed rules from the numbers on the other Insights pages. No AI model is used and no data leaves Fixer Nation.",
    "An observation says what the numbers show. Possible reasons are listed apart from it, as things to check, not conclusions.",
    "A rule stays silent when too few people stand behind it. The limits are listed at the bottom of this page.",
  ];
  if (!compareRange) notes.push("No comparison period is selected, so rules that look at change are not run.");
  return {
    range, compareRange, timezone: config.reportingTimezone, headline: headlineNumbers(input), findings, thresholds: THRESHOLDS,
    noData: findings.some((f) => f.id === "no-visits"), notes,
  };
}
