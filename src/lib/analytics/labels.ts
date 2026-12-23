// Plain-language names and metric definitions, shared by the screens and the
// CSV exports so a number is described the same way everywhere. Pure.

export const CHANNEL_LABELS: Record<string, string> = {
  direct: "Direct or unknown",
  organic_search: "Search",
  paid_search: "Paid search",
  organic_social: "Social",
  paid_social: "Paid social",
  email: "Email",
  affiliate: "Affiliate links",
  referral: "Other websites",
  other_campaign: "Other campaigns",
};

export const DEVICE_LABELS: Record<string, string> = { desktop: "Computer", mobile: "Phone", tablet: "Tablet" };
export const AUTH_LABELS: Record<string, string> = { guest: "Not signed in", signed_in: "Signed in, not a member", member: "Member" };
export const VISITOR_LABELS: Record<string, string> = { new: "New visitors", returning: "Returning visitors" };
export const SCREEN_LABELS: Record<string, string> = { small: "Small (phone)", medium: "Medium (tablet)", large: "Large (computer)" };

export function labelFor(dim: string, key: string | null): string {
  if (key === null) return "Not set";
  const maps: Record<string, Record<string, string>> = {
    channel: CHANNEL_LABELS, device: DEVICE_LABELS, auth: AUTH_LABELS, visitorType: VISITOR_LABELS, screen: SCREEN_LABELS,
  };
  return maps[dim]?.[key] ?? key;
}

/** "percent" values are fractions from 0 to 1. "percentPoints" values are already 0 to 100. */
export type Format = "count" | "percent" | "percentPoints" | "seconds" | "decimal";

export interface KpiDef {
  key: string;
  label: string;
  format: Format;
  /** Which direction is good news, for trend colors. "none" means just report the change. */
  better: "up" | "down" | "none";
  description: string;
}

export const KPI_DEFS: KpiDef[] = [
  { key: "visitors", label: "Visitors", format: "count", better: "up", description: "Different browsers that visited. This estimates people, but one person on two devices counts twice and people who did not allow analytics are not counted." },
  { key: "newVisitors", label: "New visitors", format: "count", better: "up", description: "Browsers whose first recorded visit fell in this period." },
  { key: "returningVisitors", label: "Returning visitors", format: "count", better: "up", description: "Browsers that visited in this period and had visited before it." },
  { key: "sessions", label: "Visits", format: "count", better: "up", description: "A visit is a run of activity from one browser. It ends after 30 minutes with nothing happening." },
  { key: "pageViews", label: "Page views", format: "count", better: "up", description: "Each time a page was shown. Reloading or moving to another page counts again." },
  { key: "pagesPerSession", label: "Pages per visit", format: "decimal", better: "up", description: "Page views divided by visits." },
  { key: "avgSessionSeconds", label: "Average visit length", format: "seconds", better: "up", description: "From a visit's first activity to its last, including time the page was open and the visitor was active." },
  { key: "avgEngagementSeconds", label: "Average engagement time", format: "seconds", better: "up", description: "Time a page was in view with a click, key press, scroll or touch in the last 30 seconds, averaged per visit." },
  { key: "engagedRate", label: "Engaged visits", format: "percent", better: "up", description: "Share of visits with at least 10 seconds of engagement or two or more page views." },
  { key: "bounceRate", label: "Bounce rate", format: "percent", better: "down", description: "Share of visits that were not engaged. It is 100% minus the engaged visit rate." },
  { key: "registrations", label: "New accounts", format: "count", better: "up", description: "Accounts created in this period, from the member list. Test accounts are left out." },
  { key: "newsletter", label: "Newsletter signups", format: "count", better: "up", description: "People who opted in to the newsletter in this period, from contact records. Test contacts are left out." },
  { key: "newMemberships", label: "New memberships", format: "count", better: "up", description: "Memberships started through Stripe checkout in this period, including free trials. Gift and manually granted memberships are not included." },
  { key: "conversionRate", label: "Membership conversion", format: "percentPoints", better: "up", description: "New memberships divided by visitors in the same period. Treat it as a rough guide, since a member may have first visited earlier or on another device." },
];

export function formatValue(v: number | null, f: Format): string {
  if (v === null) return "Not available";
  switch (f) {
    case "count": return Math.round(v).toLocaleString("en-US");
    case "decimal": return v.toLocaleString("en-US", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
    case "percent": return v.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 });
    case "percentPoints": return (v / 100).toLocaleString("en-US", { style: "percent", maximumFractionDigits: 1 });
    case "seconds": {
      const s = Math.round(v);
      return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    }
  }
}
