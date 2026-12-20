// Summary numbers and plain-language insights for the admin Custom fields page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface FieldLike {
  label: string;
  active: boolean;
  valueCount: number;
}

export interface FieldSummary {
  active: number;
  // Active fields no contact has a value for.
  unused: number;
  mostUsed: { label: string; valueCount: number } | null;
}

export function summarizeFields(fields: FieldLike[]): FieldSummary {
  const active = fields.filter((f) => f.active);
  let mostUsed: FieldSummary["mostUsed"] = null;
  for (const f of active) {
    if (f.valueCount > 0 && (!mostUsed || f.valueCount > mostUsed.valueCount)) {
      mostUsed = { label: f.label, valueCount: f.valueCount };
    }
  }
  return { active: active.length, unused: active.filter((f) => f.valueCount === 0).length, mostUsed };
}

export function fieldInsights(s: FieldSummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.unused > 0) {
    out.push({
      id: "custom-fields-unused",
      tone: "watch",
      text: `${plural(s.unused, "active field has", "active fields have")} no values on any contact. Switch ${s.unused === 1 ? "it" : "them"} off if you don't need ${s.unused === 1 ? "it" : "them"}.`,
      href: "/admin/custom-fields",
      linkLabel: "Check the Contacts column",
    });
  }
  return out;
}
