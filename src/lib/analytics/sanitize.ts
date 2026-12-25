// Turns raw browser values (paths, referrers, query strings) into the small,
// safe values Insights stores. Nothing here stores a full URL, a query string,
// a token or a person's name. Pure functions, no imports.

/** Pages that are never tracked at all, whether or not the visitor consented. */
const EXCLUDED_PREFIXES = [
  "/admin",
  "/admin-setup",
  "/api",
  "/design",
  "/_next",
  "/network/messages", // private messages
  "/account/checkin", // Daily Check-In
  "/account/reflections", // private journal
  "/account/focus", // personal goals
  "/invite", // contains a one-time token
  "/market/invite", // so does this
  "/reset-password",
  "/forgot-password",
  "/verify",
  "/unsubscribe",
  "/unsubscribed",
];

/** Public content whose slug is safe and useful to report (never sensitive topics). */
const CONTENT_ROUTES = [
  "/blog/[slug]",
  "/morning-boost/[slug]",
  "/resources/[slug]",
  "/events/[slug]",
  "/pathways/[slug]",
  "/challenges/[slug]",
];

const PATH_SHAPE = /^\/[A-Za-z0-9/_\[\]\-.]{0,119}$/;
const SLUG_SHAPE = /^[a-z0-9][a-z0-9-]{0,78}$/;

export function isExcludedPath(path: string): boolean {
  const p = path.toLowerCase();
  return EXCLUDED_PREFIXES.some((x) => p === x || p.startsWith(x + "/") || p.startsWith(x + "?"));
}

/**
 * Accepts a route template such as "/blog/[slug]" (what the browser sends) and
 * returns it if it is safe to store, or null if the page must not be tracked.
 * Query strings and fragments are always removed.
 */
export function normalizePath(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let p = input.split("#")[0].split("?")[0].trim();
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  if (!PATH_SHAPE.test(p)) return null;
  if (p.includes("..") || p.includes("//")) return null;
  if (isExcludedPath(p)) return null;
  return p;
}

/** The slug of a public content page, only when the route is on the allowlist. */
export function contentSlug(template: string, value: unknown): string | null {
  if (!CONTENT_ROUTES.includes(template)) return null;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return SLUG_SHAPE.test(v) ? v : null;
}

/** Host of a referrer URL with no path or query, or null for none or unusable. */
export function referrerHost(input: unknown): string | null {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048) return null;
  try {
    const u = new URL(input);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    return host.length > 0 && host.length <= 100 ? host : null;
  } catch {
    return null;
  }
}

/** True when the referrer is one of our own sites, which is not a new visit source. */
export function isInternalHost(host: string | null, ownHost: string | null): boolean {
  if (!host) return false;
  const own = (ownHost ?? "").toLowerCase().replace(/^www\./, "").split(":")[0];
  if (own && host === own) return true;
  return host === "fixernation.org" || host.endsWith(".fixernation.org");
}

export interface Campaign {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  content: string | null;
  term: string | null;
  /** Ambassador or affiliate referral code, kept only if it looks like one. */
  refCode: string | null;
  promoCode: string | null;
}

const TAG = /^[A-Za-z0-9][A-Za-z0-9 _.\-+%]{0,59}$/;
const CODE = /^[A-Za-z0-9_-]{3,24}$/;

function tag(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!TAG.test(s)) return null;
  return s.toLowerCase();
}

function code(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return CODE.test(s) ? s : null;
}

/**
 * Picks the campaign fields we keep out of whatever the browser sent. Values
 * that do not look like a plain label are dropped, which also keeps emails,
 * tokens and free text out.
 */
export function cleanCampaign(input: unknown): Campaign {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    source: tag(o.source),
    medium: tag(o.medium),
    campaign: tag(o.campaign),
    content: tag(o.content),
    term: tag(o.term),
    refCode: code(o.ref),
    promoCode: code(o.promo),
  };
}

export type Channel =
  | "direct"
  | "organic_search"
  | "paid_search"
  | "organic_social"
  | "paid_social"
  | "email"
  | "affiliate"
  | "referral"
  | "other_campaign";

const SEARCH = ["google", "bing", "duckduckgo", "yahoo", "ecosia", "baidu", "brave", "startpage", "yandex"];
const SOCIAL = ["facebook", "instagram", "twitter", "t.co", "x.com", "linkedin", "pinterest", "reddit", "youtube", "tiktok", "threads", "lnkd.in", "fb.com"];
const PAID_MEDIUM = /^(cpc|ppc|paid|paidsearch|paid-search|paid_search|paidsocial|paid-social|paid_social|display|cpm)$/;

// A bare name ("google") matches any label of the host (www.google.co.uk).
// A dotted name ("t.co") must be the whole host or its parent domain.
function hostMatches(host: string, names: string[]): boolean {
  const labels = host.split(".");
  return names.some((n) => (n.includes(".") ? host === n || host.endsWith("." + n) : labels.includes(n)));
}

/**
 * Sorts a visit into one channel. Campaign tags win over the referrer, because
 * a tagged link states its own intent. The rules are plain and documented so
 * the report can say how a visit was classified.
 */
export function classifyChannel(c: Campaign, refHost: string | null): Channel {
  const medium = c.medium ?? "";
  const source = c.source ?? "";
  if (c.refCode) return "affiliate";
  if (medium === "email" || medium === "newsletter" || source === "email") return "email";
  if (medium === "affiliate" || medium === "referral-program") return "affiliate";
  if (PAID_MEDIUM.test(medium)) {
    if (/social|facebook|instagram|linkedin|tiktok|twitter|reddit|pinterest/.test(medium + " " + source)) return "paid_social";
    return "paid_search";
  }
  if (medium === "social" || medium === "social-media" || medium === "social_media") return "organic_social";
  if (medium === "organic") return "organic_search";
  if (c.source || c.campaign || c.medium) {
    if (refHost && hostMatches(refHost, SOCIAL) && !c.medium) return "organic_social";
    return "other_campaign";
  }
  if (!refHost) return "direct";
  if (hostMatches(refHost, SEARCH)) return "organic_search";
  if (hostMatches(refHost, SOCIAL)) return "organic_social";
  return "referral";
}

/** Primary language subtag from an Accept-Language header, e.g. "en". */
export function primaryLanguage(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const first = header.split(",")[0]?.trim().split(";")[0]?.trim().toLowerCase();
  const m = first?.match(/^[a-z]{2,3}/);
  return m ? m[0] : null;
}

/** Country (ISO-2) and US-style region code from Vercel's geo headers. Never an IP. */
export function cleanGeo(country: unknown, region: unknown): { country: string | null; region: string | null } {
  const c = typeof country === "string" && /^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toUpperCase() : null;
  const r = typeof region === "string" && /^[A-Za-z0-9]{1,3}$/.test(region.trim()) ? region.trim().toUpperCase() : null;
  return { country: c, region: c ? r : null };
}

/** Screen width bucket. The exact width is never stored. */
export function screenBucket(width: unknown): "small" | "medium" | "large" | null {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return null;
  if (width < 640) return "small";
  if (width < 1024) return "medium";
  return "large";
}
