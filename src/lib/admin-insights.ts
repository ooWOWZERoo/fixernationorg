// Plain-language insights for the admin dashboard. Pure functions over numbers
// the page already loads, so they are easy to test. No thresholds are invented:
// every rule fires on a plain count being above zero (or a real gap between
// two counts) and shows nothing otherwise.

export interface InsightInput {
  funnel: { needsReview: number; paymentPending: number; territoryPending: number };
  conversion: { avgDaysToReview: number | null };
  activation: { activeProviders: number; providersWithAffiliate: number };
  // Optional so older callers keep working. A missing value means "not known",
  // which shows nothing, the same as zero.
  emailFailures24h?: number;
  pastDueMemberships?: number;
  pendingTerritoryRequests?: number;
  unreadContactMessages?: number;
}

export interface Insight {
  id: string;
  tone: "action" | "watch";
  text: string;
  href: string;
  linkLabel: string;
}

export const MAX_INSIGHTS = 3;

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export function dashboardInsights(input: InsightInput): Insight[] {
  const out: Insight[] = [];
  const { funnel, conversion, activation } = input;

  // Most important first: a broken email pipeline, then money at risk, then
  // requests people are waiting on. The original rules follow, unchanged.
  const emailFailures = input.emailFailures24h ?? 0;
  if (emailFailures > 0) {
    out.push({
      id: "email-failing",
      tone: "action",
      text: `Outgoing email is failing: ${count(emailFailures, "send has", "sends have")} failed in the last 24 hours.`,
      href: "/admin#email-health",
      linkLabel: "See the details",
    });
  }

  const pastDue = input.pastDueMemberships ?? 0;
  if (pastDue > 0) {
    out.push({
      id: "memberships-past-due",
      tone: "action",
      text: `${count(pastDue, "membership is", "memberships are")} past due.`,
      href: "/admin/memberships?status=PAST_DUE",
      linkLabel: "Show past due",
    });
  }

  const territoryRequests = input.pendingTerritoryRequests ?? 0;
  if (territoryRequests > 0) {
    out.push({
      id: "territory-requests-pending",
      tone: "watch",
      text: `${count(territoryRequests, "territory request is", "territory requests are")} waiting for a decision.`,
      href: "/admin/territory-requests",
      linkLabel: "Review requests",
    });
  }

  const unread = input.unreadContactMessages ?? 0;
  if (unread > 0) {
    out.push({
      id: "contact-messages-unread",
      tone: "watch",
      text: `${count(unread, "contact message has", "contact messages have")} not been opened yet.`,
      href: "/admin/contact",
      linkLabel: "Open messages",
    });
  }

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
