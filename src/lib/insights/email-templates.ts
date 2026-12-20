// Summary numbers and plain-language insights for the admin Email templates page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { daysSince, plural } from "@/lib/admin-stats";

export interface TemplateLike {
  name: string;
  status: string;
  campaignCount: number;
  updatedAt: string;
}

export interface TemplateSummary {
  total: number;
  lastEdited: { name: string; daysAgo: number } | null;
  // Templates no campaign uses, leaving out retired ones (unused is expected there).
  unused: number;
}

export function summarizeTemplates(templates: TemplateLike[], now: number): TemplateSummary {
  let latest: TemplateLike | null = null;
  for (const t of templates) {
    if (!latest || new Date(t.updatedAt).getTime() > new Date(latest.updatedAt).getTime()) latest = t;
  }
  const daysAgo = latest ? daysSince(latest.updatedAt, now) : null;
  return {
    total: templates.length,
    lastEdited: latest && daysAgo !== null ? { name: latest.name, daysAgo } : null,
    unused: templates.filter((t) => t.campaignCount === 0 && t.status !== "RETIRED").length,
  };
}

export function templateInsights(s: TemplateSummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.unused > 0) {
    out.push({
      id: "email-templates-unused",
      tone: "watch",
      text: `${plural(s.unused, "template isn't", "templates aren't")} used by any campaign. Use ${s.unused === 1 ? "it" : "them"} in a campaign, or retire ${s.unused === 1 ? "it" : "them"} to keep the list tidy.`,
      href: "/admin/campaigns/new",
      linkLabel: "Start a campaign",
    });
  }
  return out;
}
