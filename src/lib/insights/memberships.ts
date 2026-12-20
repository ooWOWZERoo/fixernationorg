// Plain-language insights for the admin Memberships page. Pure: numbers in, sentences out.
import type { InsightData } from "@/components/dashboard/parts";
import { money, plural } from "@/lib/admin-stats";

export interface MembershipInsightInput {
  pastDue: number;
  // Monthly value of past-due memberships, in dollars.
  pastDueMonthlyValue: number;
}

export function membershipInsights(i: MembershipInsightInput): InsightData[] {
  const out: InsightData[] = [];
  if (i.pastDue > 0) {
    out.push({
      id: "memberships-past-due",
      tone: "action",
      text: `${plural(i.pastDue, "membership is", "memberships are")} past due, about ${money(i.pastDueMonthlyValue)} a month at risk. Check the payment in Stripe and reach out to the member.`,
      href: "/admin/memberships?status=PAST_DUE",
      linkLabel: "Show past due",
    });
  }
  return out;
}
