// Summary text and plain-language insights for the admin Contacts page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface SourceCount {
  source: string;
  count: number;
}

// "signup 40 · import 22 · subscribe 10"
export function sourceHint(sources: SourceCount[]): string {
  return sources.map((s) => `${s.source} ${s.count.toLocaleString()}`).join(" · ");
}

export function contactInsights(i: { newNoList: number }): InsightData[] {
  const out: InsightData[] = [];
  if (i.newNoList > 0) {
    out.push({
      id: "contacts-new-no-list",
      tone: "watch",
      text: `${plural(i.newNoList, "contact added in the last 7 days is", "contacts added in the last 7 days are")} not on any list yet. Add them to a list so list-based campaigns can reach them.`,
      href: "/admin/lists",
      linkLabel: "Open lists",
    });
  }
  return out;
}
