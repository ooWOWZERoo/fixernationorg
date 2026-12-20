// Summary cards for the admin email templates page. Pure: no database access.
import type { StatTileData } from "@/components/dashboard/parts";
import { ageLabel, daysSince } from "@/lib/admin-stats";

export interface TemplateInput {
  key: string;
  updatedBy: string | null;
  updatedAt: Date | string;
}

export interface TemplateSummary {
  expected: number;
  seeded: number;
  // Seeded templates nobody has edited (no updatedBy), same test the table uses for "Default".
  stillDefault: number;
  lastEdited: { key: string; days: number | null } | null;
}

export function summarizeTemplates(templates: TemplateInput[], expectedKeys: string[], now: number = Date.now()): TemplateSummary {
  const known = new Set(expectedKeys);
  const rows = templates.filter((t) => known.has(t.key));
  const edited = rows.filter((t) => t.updatedBy);
  let last: TemplateInput | null = null;
  for (const t of edited) {
    if (!last || new Date(t.updatedAt).getTime() > new Date(last.updatedAt).getTime()) last = t;
  }
  return {
    expected: expectedKeys.length,
    seeded: rows.length,
    stillDefault: rows.length - edited.length,
    lastEdited: last ? { key: last.key, days: daysSince(last.updatedAt, now) } : null,
  };
}

export function templateTiles(s: TemplateSummary, labelFor: (key: string) => string): StatTileData[] {
  if (s.seeded === 0) return [];
  const tiles: StatTileData[] = [
    {
      label: "Templates",
      value: s.seeded,
      hint: s.seeded < s.expected ? `${s.expected - s.seeded} not set up yet` : "all set up",
    },
    {
      label: "Still on default text",
      value: s.stillDefault,
      hint: s.stillDefault > 0 ? "never edited by an admin" : "all have been edited",
    },
  ];
  if (s.lastEdited) {
    tiles.push({
      label: "Last edited",
      value: s.lastEdited.days === null ? "—" : s.lastEdited.days === 0 ? "Today" : `${ageLabel(s.lastEdited.days)} ago`,
      hint: labelFor(s.lastEdited.key),
      href: `/admin/message-templates/${s.lastEdited.key}`,
    });
  }
  return tiles;
}
