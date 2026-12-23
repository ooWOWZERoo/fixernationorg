// The Insights tab bar. Only sections that are built appear here, so there is
// never a tab that goes nowhere. Later phases add their tabs to this list, in
// the order the sections were specified.

export interface InsightsTab {
  href: string;
  label: string;
}

export const INSIGHTS_TABS: InsightsTab[] = [
  { href: "/admin/insights", label: "Overview" },
  { href: "/admin/insights/realtime", label: "Real-Time Activity" },
  { href: "/admin/insights/audience", label: "Audience & Geography" },
  { href: "/admin/insights/acquisition", label: "Traffic Acquisition" },
  { href: "/admin/insights/pages", label: "Pages & Behavior" },
  { href: "/admin/insights/funnels", label: "Funnels" },
  { href: "/admin/insights/campaigns", label: "Campaigns & Affiliates" },
  { href: "/admin/insights/engagement", label: "Member Engagement" },
  { href: "/admin/insights/growth", label: "Growth Insights" },
  { href: "/admin/insights/settings", label: "Analytics Settings" },
];

/** Where the single sidebar item "Fixer Nation Insights" leads. */
export const INSIGHTS_HOME = "/admin/insights";
