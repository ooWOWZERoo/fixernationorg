// Summary cards and insights for the admin Morning Boost list. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { DAY_MS, plural } from "@/lib/admin-stats";

export interface BoostEntryInput {
  id: string;
  title: string;
  publishedAt: Date | string | null;
}

export interface MorningBoostSummary {
  total: number;
  published: number;
  scheduledAhead: number;
  scheduledNext7Days: number;
  drafts: number;
  next: { id: string; title: string; daysAway: number } | null;
}

function utcDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

// Same day convention as the public site: a publish date of today or earlier is live,
// a later day is scheduled, no date is a draft.
export function summarizeMorningBoost(entries: BoostEntryInput[], now: number = Date.now()): MorningBoostSummary {
  const today = utcDay(now);
  let published = 0;
  let drafts = 0;
  let scheduledAhead = 0;
  let scheduledNext7Days = 0;
  let next: MorningBoostSummary["next"] = null;
  for (const e of entries) {
    if (!e.publishedAt) {
      drafts += 1;
      continue;
    }
    const daysAway = Math.round((utcDay(new Date(e.publishedAt).getTime()) - today) / DAY_MS);
    if (daysAway <= 0) {
      published += 1;
      continue;
    }
    scheduledAhead += 1;
    if (daysAway <= 7) scheduledNext7Days += 1;
    if (!next || daysAway < next.daysAway) next = { id: e.id, title: e.title, daysAway };
  }
  return { total: entries.length, published, scheduledAhead, scheduledNext7Days, drafts, next };
}

export function morningBoostTiles(s: MorningBoostSummary): StatTileData[] {
  if (s.total === 0) return [];
  const gap = s.scheduledNext7Days === 0;
  const tiles: StatTileData[] = [
    { label: "Published", value: s.published, hint: "live now" },
    {
      label: "Scheduled ahead",
      value: s.scheduledAhead,
      hint: gap ? "none in the next 7 days" : `${s.scheduledNext7Days} in the next 7 days`,
      tone: gap ? "watch" : undefined,
    },
  ];
  if (s.next) {
    tiles.push({
      label: "Next scheduled",
      value: s.next.daysAway === 1 ? "Tomorrow" : `In ${plural(s.next.daysAway, "day")}`,
      hint: s.next.title,
      href: `/admin/morning-boost/${s.next.id}`,
    });
  }
  tiles.push({ label: "Drafts", value: s.drafts, hint: s.drafts > 0 ? "no publish date yet" : undefined });
  return tiles;
}

export function morningBoostInsights(s: MorningBoostSummary): InsightData[] {
  if (s.total === 0 || s.scheduledNext7Days > 0) return [];
  const text =
    s.next === null
      ? "Nothing is scheduled ahead. Give a draft a publish date or write a new entry."
      : `Nothing is scheduled in the next 7 days. The next entry, "${s.next.title}", is ${s.next.daysAway === 1 ? "tomorrow" : `in ${plural(s.next.daysAway, "day")}`}.`;
  return [{ id: "schedule-gap", tone: "action", text, href: "/admin/morning-boost/new", linkLabel: "Write an entry" }];
}
