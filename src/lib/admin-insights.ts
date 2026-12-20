// Plain-language insights for the admin dashboard. Pure functions over numbers
// the page already loads, so they are easy to test. No thresholds are invented:
// every rule fires on a plain count being above zero (or a real gap between
// two counts) and shows nothing otherwise.

export interface InsightInput {
  funnel: { needsReview: number; paymentPending: number; territoryPending: number };
  conversion: { avgDaysToReview: number | null };
  activation: { activeProviders: number; providersWithAffiliate: number };
}

export interface Insight {
  id: string;
  tone: "action" | "watch";
  text: string;
  href: string;
  linkLabel: string;
}

export const MAX_INSIGHTS = 3;

export function dashboardInsights(input: InsightInput): Insight[] {
  const out: Insight[] = [];
  const { funnel, conversion, activation } = input;

  if (funnel.needsReview > 0) {
    const n = funnel.needsReview;
    const avg =
      conversion.avgDaysToReview !== null ? ` Reviews have averaged ${conversion.avgDaysToReview} days.` : "";
    out.push({
      id: "needs-review",
      tone: "action",
      text: `${n} ${n === 1 ? "application is" : "applications are"} waiting for a first review.${avg}`,
      href: "/admin/applications?tab=QUEUE",
      linkLabel: "Open the queue",
    });
  }

  if (funnel.paymentPending > 0) {
    const n = funnel.paymentPending;
    out.push({
      id: "payment-pending",
      tone: "watch",
      text: `${n} accepted ${n === 1 ? "applicant has" : "applicants have"} not paid yet.`,
      href: "/admin/applications?tab=ACCEPTED",
      linkLabel: "See who",
    });
  }

  if (funnel.territoryPending > 0) {
    const n = funnel.territoryPending;
    out.push({
      id: "territory-pending",
      tone: "watch",
      text: `${n} accepted ${n === 1 ? "applicant is" : "applicants are"} waiting on a territory.`,
      href: "/admin/territory-requests",
      linkLabel: "Review territory requests",
    });
  }

  const gap = activation.activeProviders - activation.providersWithAffiliate;
  if (activation.activeProviders > 0 && gap > 0) {
    out.push({
      id: "provider-affiliate-gap",
      tone: "watch",
      text: `${gap} of ${activation.activeProviders} active service providers ${gap === 1 ? "has" : "have"} no affiliate yet.`,
      href: "/admin/affiliates",
      linkLabel: "Open affiliates",
    });
  }

  return out.slice(0, MAX_INSIGHTS);
}
