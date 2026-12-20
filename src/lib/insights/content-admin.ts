// Summary cards and insights for the admin blog, resources and release notes lists. Pure: no database access.
import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { daysSince, plural } from "@/lib/admin-stats";

export const STALE_DRAFT_DAYS = 30;

export interface ContentRow {
  id: string;
  publishedAt: Date | string | null;
  updatedAt: Date | string;
}

export interface ContentSummary {
  total: number;
  published: number;
  drafts: number;
  // Drafts not edited for more than STALE_DRAFT_DAYS.
  staleDrafts: number;
  // The draft that has gone longest without an edit.
  oldestDraft: { id: string; days: number } | null;
  daysSinceLastPublish: number | null;
}

export function summarizeContent(rows: ContentRow[], now: number = Date.now()): ContentSummary {
  const published = rows.filter((r) => r.publishedAt);
  const drafts = rows.filter((r) => !r.publishedAt);

  let oldestDraft: ContentSummary["oldestDraft"] = null;
  let staleDrafts = 0;
  for (const d of drafts) {
    const days = daysSince(d.updatedAt, now);
    if (days === null) continue;
    if (days > STALE_DRAFT_DAYS) staleDrafts += 1;
    if (!oldestDraft || days > oldestDraft.days) oldestDraft = { id: d.id, days };
  }

  const lastPublishedMs = published.reduce((max, r) => Math.max(max, new Date(r.publishedAt as string | Date).getTime()), 0);
  return {
    total: rows.length,
    published: published.length,
    drafts: drafts.length,
    staleDrafts,
    oldestDraft,
    daysSinceLastPublish: published.length > 0 && lastPublishedMs > 0 ? daysSince(new Date(lastPublishedMs), now) : null,
  };
}

interface TileOptions {
  basePath: string;
  // Release notes: drafts are the thing that needs a person, so the tile says so.
  draftsNeedAction?: boolean;
  draftsLabel?: string;
  draftsHint?: string;
}

export function contentTiles(s: ContentSummary, opts: TileOptions): StatTileData[] {
  if (s.total === 0) return [];
  const draftHref = opts.draftsNeedAction && s.oldestDraft ? `${opts.basePath}/${s.oldestDraft.id}` : undefined;
  const tiles: StatTileData[] = [
    { label: "Published", value: s.published },
    {
      label: opts.draftsLabel ?? "Drafts",
      value: s.drafts,
      hint: s.drafts > 0 ? opts.draftsHint : undefined,
      tone: opts.draftsNeedAction && s.drafts > 0 ? "action" : undefined,
      href: draftHref,
    },
    {
      label: "Stale drafts",
      value: s.staleDrafts,
      hint: `not edited in over ${STALE_DRAFT_DAYS} days`,
      tone: s.staleDrafts > 0 ? "watch" : undefined,
    },
  ];
  if (s.daysSinceLastPublish !== null) {
    tiles.push({
      label: "Days since last publish",
      value: s.daysSinceLastPublish,
      hint: s.daysSinceLastPublish === 0 ? "something went live today" : undefined,
    });
  }
  return tiles;
}

export function contentInsights(
  s: ContentSummary,
  opts: { basePath: string; noun: string; finishVerb?: string },
): InsightData[] {
  if (s.staleDrafts <= 0 || !s.oldestDraft) return [];
  const n = s.staleDrafts;
  return [
    {
      id: "stale-drafts",
      tone: "watch",
      text: `${plural(n, `${opts.noun} draft`)} ${n === 1 ? "hasn't" : "haven't"} been edited in over ${STALE_DRAFT_DAYS} days. ${
        opts.finishVerb ?? "Finish or clear out the oldest first."
      }`,
      href: `${opts.basePath}/${s.oldestDraft.id}`,
      linkLabel: "Open the oldest",
    },
  ];
}
