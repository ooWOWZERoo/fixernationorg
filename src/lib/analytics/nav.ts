// The Insights tab bar. Only sections that are built appear here, so there is
// never a tab that goes nowhere. Later phases add their tabs to this list.

export interface InsightsTab {
  href: string;
  label: string;
}

export const INSIGHTS_TABS: InsightsTab[] = [
  { href: "/admin/insights/realtime", label: "Real-Time Activity" },
  { href: "/admin/insights/settings", label: "Analytics Settings" },
];

/** Where the single sidebar item "Fixer Nation Insights" leads. */
export const INSIGHTS_HOME = "/admin/insights";
