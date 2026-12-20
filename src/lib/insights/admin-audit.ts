// Plain-language insights for the admin Audit log. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

// Actions the audit page already labels that remove data, weaken security or change who can do what.
export const SENSITIVE_AUDIT_ACTIONS = [
  "mfa.disabled",
  "user.role_changed",
  "blog.deleted",
  "resource.deleted",
  "morning_boost.deleted",
  "group.deleted",
  "tunebrain.single_game_reset",
  "tunebrain.full_reset",
  "tunebrain.badge_reset",
  "tunebrain.goal_reset",
];

export interface AuditInsightInput {
  sensitive24h: number;
  // Plain labels of the sensitive actions seen in the last 24 hours, no duplicates.
  sensitiveLabels: string[];
}

export function auditInsights(i: AuditInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.sensitive24h > 0) {
    const kinds = i.sensitiveLabels.length > 0 ? ` (${i.sensitiveLabels.join(", ")})` : "";
    out.push({
      id: "audit-sensitive-24h",
      tone: "watch",
      text: `${plural(i.sensitive24h, "sensitive action was", "sensitive actions were")} logged in the last 24 hours${kinds}. Check each one was expected.`,
      href: "/admin/audit?category=all&range=7",
      linkLabel: "Review the log",
    });
  }
  return out;
}
