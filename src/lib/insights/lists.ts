// Summary numbers and plain-language insights for the admin Contact lists page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface ListLike {
  id: string;
  name: string;
  memberCount: number;
}

export interface ListSummary {
  total: number;
  largest: { name: string; memberCount: number } | null;
  empty: ListLike[];
}

export function summarizeLists(lists: ListLike[]): ListSummary {
  let largest: ListSummary["largest"] = null;
  for (const l of lists) {
    if (l.memberCount > 0 && (!largest || l.memberCount > largest.memberCount)) {
      largest = { name: l.name, memberCount: l.memberCount };
    }
  }
  return { total: lists.length, largest, empty: lists.filter((l) => l.memberCount === 0) };
}

export function listInsights(s: ListSummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.empty.length > 0) {
    out.push({
      id: "lists-empty",
      tone: "watch",
      text:
        s.empty.length === 1
          ? `${s.empty[0].name} has no contacts. Add some, or delete the list if you no longer need it.`
          : `${plural(s.empty.length, "list has", "lists have")} no contacts. Add some, or delete the lists you no longer need.`,
      href: s.empty.length === 1 ? `/admin/lists/${s.empty[0].id}` : "/admin/lists",
      linkLabel: s.empty.length === 1 ? "Open the list" : "Review lists",
    });
  }
  return out;
}
