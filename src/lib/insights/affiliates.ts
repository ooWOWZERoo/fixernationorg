// Summary numbers and plain-language insights for the admin Affiliates page. Pure.
import type { InsightData } from "@/components/dashboard/parts";
import { money, plural } from "@/lib/admin-stats";

export interface AffiliateLike {
  affiliateType: string;
  status: string;
  taxOnboardingDone: boolean;
  payoutOnboardingDone: boolean;
  totalOwed: number;
  totalPaid: number;
  name: string;
  territory: string | null;
  referrals: number | null;
}

export interface AffiliateSummary {
  owed: number;
  paid: number;
  owedAffiliates: number;
  // Active ambassador-type affiliates with no territory on their profile.
  activeNoTerritory: number;
  // Active or pending affiliates who have not finished both tax and payout setup.
  setupIncomplete: number;
  topReferrer: { name: string; referrals: number } | null;
}

export function summarizeAffiliates(list: AffiliateLike[]): AffiliateSummary {
  let owed = 0;
  let paid = 0;
  let owedAffiliates = 0;
  let activeNoTerritory = 0;
  let setupIncomplete = 0;
  let top: AffiliateSummary["topReferrer"] = null;
  for (const a of list) {
    owed += a.totalOwed;
    paid += a.totalPaid;
    if (a.totalOwed > 0) owedAffiliates++;
    if (a.status === "ACTIVE" && a.affiliateType === "AMBASSADOR" && !a.territory) activeNoTerritory++;
    if ((a.status === "ACTIVE" || a.status === "PENDING") && !(a.taxOnboardingDone && a.payoutOnboardingDone)) {
      setupIncomplete++;
    }
    if (a.referrals && a.referrals > 0 && (!top || a.referrals > top.referrals)) {
      top = { name: a.name, referrals: a.referrals };
    }
  }
  return { owed, paid, owedAffiliates, activeNoTerritory, setupIncomplete, topReferrer: top };
}

export function affiliateInsights(s: AffiliateSummary): InsightData[] {
  const out: InsightData[] = [];
  if (s.owed > 0) {
    out.push({
      id: "affiliates-owed",
      tone: "action",
      text: `${money(s.owed)} in approved commission is owed to ${plural(s.owedAffiliates, "affiliate")}. Open each one to review and mark it as paid.`,
      href: "/admin/commissions",
      linkLabel: "Open commissions",
    });
  }
  if (s.setupIncomplete > 0) {
    out.push({
      id: "affiliates-setup",
      tone: "watch",
      text: `${plural(s.setupIncomplete, "active or pending affiliate has", "active or pending affiliates have")} not finished tax and payout setup, so they can't be paid yet. Reach out and ask them to finish.`,
      href: "/admin/affiliates",
      linkLabel: "Check the Setup column",
    });
  }
  return out;
}
