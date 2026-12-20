// Facts worth a glance on the affiliate, ambassador and provider account pages.
// Display only: nothing here touches commissions or promo-code logic, and no
// thresholds are invented. Each line states something the page data shows.

export interface AffiliateInsightInput {
  promoCodes: { usedCount: number; maxUses: number | null }[];
  activeTerritories: number;
  pendingRequests: number;
}

export interface AffiliateInsight {
  id: string;
  text: string;
  href: string;
  linkLabel: string;
}

export const MAX_AFFILIATE_INSIGHTS = 3;

export function affiliateInsights(input: AffiliateInsightInput): AffiliateInsight[] {
  const out: AffiliateInsight[] = [];
  const codes = input.promoCodes;

  const full = codes.filter((c) => c.maxUses !== null && c.maxUses > 0 && c.usedCount >= c.maxUses);
  if (full.length > 0) {
    out.push({
      id: "code-full",
      text:
        full.length === 1
          ? `One of your codes has used all ${full[0].maxUses} of its uses.`
          : `${full.length} of your codes have used all of their uses.`,
      href: "#promo-codes",
      linkLabel: "See your codes",
    });
  }

  if (codes.length > 0 && codes.every((c) => c.usedCount === 0)) {
    out.push({
      id: "code-unused",
      text: codes.length === 1 ? "No one has used your promo code yet." : "No one has used your promo codes yet.",
      href: "#promo-codes",
      linkLabel: "Copy your link",
    });
  }

  if (input.activeTerritories === 0 && input.pendingRequests === 0) {
    out.push({
      id: "no-territory",
      text: "You do not have a territory yet.",
      href: "#territory",
      linkLabel: "Request one",
    });
  }

  return out.slice(0, MAX_AFFILIATE_INSIGHTS);
}
