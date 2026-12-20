// Pure ranking for the admin Cmd/Ctrl+K palette. No React, no browser, no
// database: the component and the API route feed data in and render what comes out.

export type PagePick = { href: string; label: string; group: string };

export type RecordPick = {
  type: string; // "User", "Contact", "Product", ...
  id: string;
  title: string;
  subtitle: string;
  href: string;
};

export type RecentEntry = { href: string; label: string; subtitle?: string };

export type PaletteSection = "Pinned" | "Recent" | "Pages" | "Records";

export type PaletteItem = {
  key: string;
  section: PaletteSection;
  label: string;
  secondary: string;
  href: string;
  pinned: boolean;
  isPage: boolean;
};

export const MIN_QUERY_LENGTH = 2;
export const MAX_PAGE_RESULTS = 8;
export const MAX_TOTAL_RESULTS = 12;
export const MAX_RECENT = 6;
export const MAX_PINNED = 12;

export function cleanQuery(q: string): string {
  return q.trim().replace(/\s+/g, " ");
}

export function isSearchableQuery(q: string): boolean {
  return cleanQuery(q).length >= MIN_QUERY_LENGTH;
}

// Higher is a better match; 0 means no match.
export function scorePage(page: PagePick, query: string): number {
  const q = cleanQuery(query).toLowerCase();
  if (!q) return 0;
  const label = page.label.toLowerCase();
  if (label === q) return 100;
  if (label.startsWith(q)) return 80;
  if (label.split(/[\s&-]+/).some((w) => w.startsWith(q))) return 60;
  if (label.includes(q)) return 40;
  if (page.group.toLowerCase().includes(q)) return 20;
  return 0;
}

export function pushRecent(list: RecentEntry[], entry: RecentEntry, max = MAX_RECENT): RecentEntry[] {
  return [entry, ...list.filter((e) => e.href !== entry.href)].slice(0, max);
}

export function toggleFavorite(list: string[], href: string): string[] {
  return list.includes(href) ? list.filter((h) => h !== href) : [...list, href].slice(-MAX_PINNED);
}

// localStorage holds whatever a browser extension or an older version left
// behind, so read it defensively.
export function parseStringList(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function parseRecentList(raw: string | null): RecentEntry[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (x): x is RecentEntry =>
          !!x && typeof x.href === "string" && x.href.startsWith("/admin") && typeof x.label === "string"
      )
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

type RankInput = {
  pages: PagePick[];
  query: string;
  favorites: string[];
  recent: RecentEntry[];
  records: RecordPick[];
};

function pageItem(p: PagePick, section: PaletteSection, pinned: boolean): PaletteItem {
  return { key: `page:${p.href}`, section, label: p.label, secondary: p.group, href: p.href, pinned, isPage: true };
}

export function rankPalette({ pages, query, favorites, recent, records }: RankInput): PaletteItem[] {
  const q = cleanQuery(query);
  const pinnedSet = new Set(favorites);
  const byHref = new Map(pages.map((p) => [p.href, p]));

  if (!q) {
    const out: PaletteItem[] = [];
    const seen = new Set<string>();
    for (const href of favorites) {
      const p = byHref.get(href);
      if (p && !seen.has(href)) {
        seen.add(href);
        out.push(pageItem(p, "Pinned", true));
      }
    }
    for (const r of recent) {
      if (seen.has(r.href)) continue;
      seen.add(r.href);
      const p = byHref.get(r.href);
      out.push(
        p
          ? pageItem(p, "Recent", false)
          : { key: `recent:${r.href}`, section: "Recent", label: r.label, secondary: r.subtitle ?? "", href: r.href, pinned: false, isPage: false }
      );
    }
    if (out.length === 0) {
      return pages.slice(0, MAX_PAGE_RESULTS).map((p) => pageItem(p, "Pages", false));
    }
    return out.slice(0, MAX_TOTAL_RESULTS);
  }

  const recentRank = new Map(recent.map((r, i) => [r.href, i]));
  const scored = pages
    .map((p, index) => {
      const base = scorePage(p, q);
      if (base === 0) return null;
      // Pinned and recent pages win ties and nudge close matches, but never
      // beat a clearly better text match.
      const boost = (pinnedSet.has(p.href) ? 5 : 0) + (recentRank.has(p.href) ? 3 : 0);
      return { p, score: base + boost, index };
    })
    .filter((x): x is { p: PagePick; score: number; index: number } => x !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, MAX_PAGE_RESULTS);

  const pageItems = scored.map(({ p }) => pageItem(p, "Pages", pinnedSet.has(p.href)));
  const room = Math.max(0, MAX_TOTAL_RESULTS - pageItems.length);
  const recordItems: PaletteItem[] = [];
  for (const r of records) {
    if (recordItems.length >= room) break;
    const key = `record:${r.type}:${r.id}`;
    if (recordItems.some((i) => i.key === key)) continue;
    recordItems.push({
      key,
      section: "Records",
      label: r.title,
      secondary: r.subtitle ? `${r.type}, ${r.subtitle}` : r.type,
      href: r.href,
      pinned: false,
      isPage: false,
    });
  }
  return [...pageItems, ...recordItems];
}
