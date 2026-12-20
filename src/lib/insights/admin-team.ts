// Plain-language insights for the admin Team page. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { plural } from "@/lib/admin-stats";

export interface TeamInsightInput {
  expiringInvites: number;
  adminsWithoutMfa: number;
}

export function teamInsights(i: TeamInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.adminsWithoutMfa > 0) {
    out.push({
      id: "team-admins-without-mfa",
      tone: "action",
      text: `${plural(i.adminsWithoutMfa, "admin has", "admins have")} not turned on two-step sign-in. Ask them to enable it from their Security page.`,
      href: "/admin/users",
      linkLabel: "See the Users page",
    });
  }
  if (i.expiringInvites > 0) {
    out.push({
      id: "team-invites-expiring",
      tone: "watch",
      text: `${plural(i.expiringInvites, "invite expires", "invites expire")} within 3 days. Remind the person, or revoke it and send a new one.`,
      href: "/admin/team#pending-invites",
      linkLabel: "Show pending invites",
    });
  }
  return out;
}
