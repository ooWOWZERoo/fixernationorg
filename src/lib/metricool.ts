// Metricool web tracking (Operation 3000). The tracking id is public by design: it is the
// same value Metricool shows in its install snippet. Pure helpers only, so the rules can be tested.

export const METRICOOL_HASH = "16502bf46b752fda7c70c16b0623d211";
export const METRICOOL_SCRIPT_SRC = "https://tracker.metricool.com/resources/be.js";
export const METRICOOL_SCRIPT_ID = "fn-metricool";

/** The only sites that report to Metricool. Preview and local copies never do, so test visits stay out of the brand's numbers. */
const METRICOOL_HOSTS = ["fixernation.org", "www.fixernation.org"];

/**
 * Public marketing pages, by Next route template (router.pathname). An allowlist, on purpose: anything
 * not listed here, including every account, community, wellness, sign-in, checkout, admin and marketplace
 * page, never loads or reports to Metricool. Metricool receives the full page address, so a page that can
 * carry a token, a code or a person's details in its address must not be on this list.
 */
const EXACT_PAGES = new Set([
  "/", "/about", "/contact", "/blog", "/resources", "/events", "/pathways", "/challenges", "/morning-boost",
  "/books", "/join", "/providers", "/ambassadors", "/brand-ambassador", "/service-provider",
  "/become-a-provider", "/become-an-affiliate", "/become-an-ambassador", "/trial-landing",
  "/privacy", "/terms", "/cookie-policy",
]);

/** Public content detail pages (the same set Insights already treats as public content). */
const CONTENT_PAGES = new Set([
  "/blog/[slug]", "/resources/[slug]", "/events/[slug]", "/pathways/[slug]", "/challenges/[slug]",
  "/morning-boost/[slug]", "/books/[slug]",
]);

export function isMetricoolPage(routeTemplate: string | null | undefined): boolean {
  if (typeof routeTemplate !== "string") return false;
  return EXACT_PAGES.has(routeTemplate) || CONTENT_PAGES.has(routeTemplate);
}

export function isMetricoolHost(hostname: string | null | undefined): boolean {
  return typeof hostname === "string" && METRICOOL_HOSTS.includes(hostname.toLowerCase());
}

/** One decision for "may we send this page view to Metricool right now". Consent comes first. */
export function shouldReportToMetricool(a: { consent: "granted" | "declined" | null; privacySignal: boolean; hostname: string | null | undefined; routeTemplate: string | null | undefined }): boolean {
  if (a.privacySignal || a.consent !== "granted") return false;
  return isMetricoolHost(a.hostname) && isMetricoolPage(a.routeTemplate);
}
