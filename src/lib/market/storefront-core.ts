// Public storefront rules: what a visitor may see, and how it is worded. Pure: no database,
// so it can be unit tested. storefront.ts runs the queries and hands the rows to the
// mappers here. The mappers copy fields one by one and never spread a row, so a field
// that is added to a query later cannot reach a page by accident.
import { z } from "zod";
import { isProduction, type MarketEnv } from "./flags-core";
import { mediaUrlProblem, LISTING_TYPES, type ListingTypeName } from "./listing-rules";
import { returnText, returnTermsOf, type ReturnColumns, type ReturnText } from "./return-terms";
import { formatBps, formatCents } from "./terms-form";

/**
 * Show "Only N left" at or under this many. Above it the page just says "In stock", so the
 * exact count stays private. The owner can change the number here; it is not a business rule.
 */
export const LOW_STOCK_THRESHOLD = 5;
export const MAX_PUBLIC_QUERY_LENGTH = 100;
export const SEARCH_RATE_LIMIT = { max: 60, windowMs: 60_000 } as const;

export type VisibilityEnv = Pick<MarketEnv, "vercelEnv" | "onVercel">;

/**
 * Test sellers are for rehearsals. On the production site only an admin may see their
 * listings; everywhere else (Preview, local) anyone who can reach the open market may.
 * Callers have already passed the market switch, so this only decides the test-seller part.
 */
export function testSellersVisible(env: VisibilityEnv, viewerIsAdmin: boolean): boolean {
  return !isProduction(env) || viewerIsAdmin;
}

/** Search engines get in only on production, while the header link is on too (isMarketLinkShown), and when nothing on the page is a test. */
export function robotsContent(env: VisibilityEnv, linkShown: boolean, showsTestSeller: boolean): "index,follow" | "noindex,nofollow" {
  return env.vercelEnv === "production" && linkShown && !showsTestSeller ? "index,follow" : "noindex,nofollow";
}

export function siteOrigin(env: { appUrl?: string | null; authUrl?: string | null }): string {
  const raw = env.appUrl || env.authUrl || "https://fixernation.org";
  return raw.replace(/\/+$/, "");
}

/** Only an https picture from the allowed image host is ever shown, whatever was saved. */
export function safeImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  return mediaUrlProblem(url, { preview: false }) === null ? url : null;
}

// ---- stock ----------------------------------------------------------------

export type StockState = "in" | "low" | "out";
export interface StockView {
  state: StockState;
  /** Set only when state is "low". */
  left: number | null;
}

/** stockQty null means unlimited. The reserved count is used here and never returned. */
export function stockView(stockQty: number | null, reservedQty: number): StockView {
  if (stockQty === null) return { state: "in", left: null };
  const available = Math.max(0, stockQty - Math.max(0, reservedQty));
  if (available === 0) return { state: "out", left: null };
  if (available <= LOW_STOCK_THRESHOLD) return { state: "low", left: available };
  return { state: "in", left: null };
}

export function stockLabel(s: StockView): string {
  if (s.state === "out") return "Sold out";
  if (s.state === "low") return "Only " + s.left + " left";
  return "In stock";
}

/** One option shows its own state. With several, it is sold out only when every option is. */
export function listingStock(views: StockView[]): StockView {
  if (views.length === 0) return { state: "in", left: null };
  if (views.length === 1) return views[0];
  return views.every((v) => v.state === "out") ? { state: "out", left: null } : { state: "in", left: null };
}

// ---- wording --------------------------------------------------------------

export function priceText(minCents: number, maxCents: number): string {
  return minCents === maxCents ? formatCents(minCents) : formatCents(minCents) + " to " + formatCents(maxCents);
}

export function shippingNote(
  profile: { flatRateCents: number; freeOverCents: number | null } | null,
  type: ListingTypeName,
): { flat: string; freeOver: string | null } | null {
  if (type !== "GOODS_PHYSICAL" || !profile) return null;
  const flat = profile.flatRateCents === 0 ? "Free shipping" : "plus " + formatCents(profile.flatRateCents) + " shipping";
  const freeOver = profile.freeOverCents !== null && profile.flatRateCents > 0 ? "Free shipping on orders of " + formatCents(profile.freeOverCents) + " or more" : null;
  return { flat, freeOver };
}

/** Shown with every seller-written license or insurance note, so it can't pass for a checked credential (U7). */
export const SELLER_PROVIDED_LABEL = "Provided by the seller, not checked";

export function durationText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return m + " min";
  return m === 0 ? h + (h === 1 ? " hour" : " hours") : h + " hr " + m + " min";
}

export function leadTimeText(hours: number): string | null {
  if (hours <= 0) return null;
  if (hours >= 48 && hours % 24 === 0) return "Book at least " + hours / 24 + " days ahead";
  return "Book at least " + hours + (hours === 1 ? " hour" : " hours") + " ahead";
}

export function depositText(bps: number): string {
  if (bps <= 0) return "No deposit";
  if (bps >= 10_000) return "Paid in full when you book";
  return formatBps(bps) + " deposit when you book";
}

export function freeCancelText(hours: number | null): string | null {
  if (hours === null) return null;
  if (hours === 0) return "Free to cancel until the start time";
  return "Free to cancel up to " + hours + (hours === 1 ? " hour" : " hours") + " before the start";
}

export const TYPE_LABEL: Record<ListingTypeName, string> = {
  GOODS_PHYSICAL: "Physical item",
  GOODS_DIGITAL: "Digital item",
  SERVICE: "Service",
};

/**
 * The buy button. Physical goods can go in the cart once checkout is open. Digital
 * items have no checkout yet, so they stay off even when the flags are on. A booking
 * is paid for at checkout, so it needs both.
 */
export function buyAction(type: ListingTypeName, flags: { checkoutOpen: boolean; bookingOpen: boolean }): { available: boolean; label: string } {
  if (type === "SERVICE") return flags.checkoutOpen && flags.bookingOpen ? { available: true, label: "Book" } : { available: false, label: "Booking opens soon" };
  if (type === "GOODS_PHYSICAL" && flags.checkoutOpen) return { available: true, label: "Add to cart" };
  return { available: false, label: "Checkout opens soon" };
}

/** One option a buyer can put in the cart. The id is the only one the public pages ever carry. */
export interface CartOption {
  variantId: string;
  label: string;
  priceCents: number;
  stock: StockView;
}

export function toCartOptions(row: { priceCents: number; variants: { id: string; label: string; priceCents: number | null; stockQty: number | null; reservedQty: number }[] }): CartOption[] {
  return row.variants.map((v) => ({ variantId: v.id, label: v.label, priceCents: v.priceCents ?? row.priceCents, stock: stockView(v.stockQty, v.reservedQty) }));
}

// ---- public shapes --------------------------------------------------------

export interface PublicCard {
  slug: string;
  type: ListingTypeName;
  title: string;
  imageUrl: string | null;
  minCents: number;
  maxCents: number;
  categoryName: string;
  categorySlug: string;
  sellerName: string;
  sellerSlug: string;
}

export interface CardRow {
  type: ListingTypeName;
  title: string;
  slug: string;
  priceCents: number;
  category: { name: string; slug: string };
  seller: { displayName: string; slug: string };
  media: { url: string }[];
  variants: { priceCents: number | null }[];
}

function range(base: number, variantPrices: (number | null)[]): { min: number; max: number } {
  const prices = variantPrices.length === 0 ? [base] : variantPrices.map((p) => p ?? base);
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

export function toPublicCard(row: CardRow): PublicCard {
  const { min, max } = range(row.priceCents, row.variants.map((v) => v.priceCents));
  return {
    slug: row.slug,
    type: row.type,
    title: row.title,
    imageUrl: safeImageUrl(row.media[0]?.url),
    minCents: min,
    maxCents: max,
    categoryName: row.category.name,
    categorySlug: row.category.slug,
    sellerName: row.seller.displayName,
    sellerSlug: row.seller.slug,
  };
}

export interface PublicService {
  duration: string;
  deposit: string;
  leadTime: string | null;
  freeCancel: string | null;
  cancelPolicyNote: string | null;
  licenseNote: string | null;
  insuranceNote: string | null;
  serviceAreaNote: string | null;
  areas: string[];
}

export interface PublicListing {
  slug: string;
  type: ListingTypeName;
  typeLabel: string;
  title: string;
  description: string;
  category: { name: string; slug: string; parent: { name: string; slug: string } | null };
  seller: { displayName: string; slug: string; bio: string | null; logoUrl: string | null };
  images: string[];
  minCents: number;
  maxCents: number;
  /** Only when there is more than one option; a single "Default" option is not worth showing. */
  variants: { label: string; priceCents: number; stock: StockView }[];
  stock: StockView;
  shipping: { flat: string; freeOver: string | null } | null;
  packedWithinDays: number | null;
  /** The seller's own return terms. Null for a service, and when they haven't set any. */
  returns: ReturnText | null;
  service: PublicService | null;
}

export interface ListingRow extends CardRow, ReturnColumns {
  description: string;
  currency: string;
  handlingDays: number | null;
  category: { name: string; slug: string; parent: { name: string; slug: string } | null };
  seller: { displayName: string; slug: string; bio: string | null; logoUrl: string | null };
  media: { kind: string; url: string }[];
  shippingProfile: { flatRateCents: number; freeOverCents: number | null; handlingDays: number } | null;
  variants: { label: string; priceCents: number | null; stockQty: number | null; reservedQty: number }[];
  serviceDetail: {
    durationMinutes: number;
    depositBps: number;
    cancelFreeHours: number | null;
    cancelPolicyNote: string | null;
    leadTimeHours: number;
    licenseNote: string | null;
    insuranceNote: string | null;
    serviceAreaNote: string | null;
  } | null;
  territories: { territory: { name: string; status: string } }[];
}

const blankToNull = (v: string | null | undefined): string | null => (v && v.trim() !== "" ? v : null);

/** `ruleCancelHours` is our cutoff for a service that doesn't set one. Without it, such a service shows no cutoff. */
export function toPublicListing(row: ListingRow, ruleCancelHours: number | null = null): PublicListing {
  const { min, max } = range(row.priceCents, row.variants.map((v) => v.priceCents));
  const views = row.variants.map((v) => stockView(v.stockQty, v.reservedQty));
  const d = row.type === "SERVICE" ? row.serviceDetail : null;
  const physical = row.type === "GOODS_PHYSICAL";
  return {
    slug: row.slug,
    type: row.type,
    typeLabel: TYPE_LABEL[row.type],
    title: row.title,
    description: row.description,
    category: {
      name: row.category.name,
      slug: row.category.slug,
      parent: row.category.parent ? { name: row.category.parent.name, slug: row.category.parent.slug } : null,
    },
    seller: {
      displayName: row.seller.displayName,
      slug: row.seller.slug,
      bio: blankToNull(row.seller.bio),
      logoUrl: safeImageUrl(row.seller.logoUrl),
    },
    images: row.media.filter((m) => m.kind === "IMAGE").map((m) => safeImageUrl(m.url)).filter((u): u is string => u !== null),
    minCents: min,
    maxCents: max,
    variants:
      row.type === "SERVICE" || row.variants.length < 2
        ? []
        : row.variants.map((v, i) => ({ label: v.label, priceCents: v.priceCents ?? row.priceCents, stock: views[i] })),
    stock: row.type === "SERVICE" ? { state: "in", left: null } : listingStock(views),
    shipping: shippingNote(row.shippingProfile ? { flatRateCents: row.shippingProfile.flatRateCents, freeOverCents: row.shippingProfile.freeOverCents } : null, row.type),
    packedWithinDays: physical ? row.handlingDays ?? row.shippingProfile?.handlingDays ?? null : null,
    returns: returnText(returnTermsOf(row)),
    service: d
      ? {
          duration: durationText(d.durationMinutes),
          deposit: depositText(d.depositBps),
          leadTime: leadTimeText(d.leadTimeHours),
          freeCancel: freeCancelText(d.cancelFreeHours ?? ruleCancelHours),
          cancelPolicyNote: blankToNull(d.cancelPolicyNote),
          licenseNote: blankToNull(d.licenseNote),
          insuranceNote: blankToNull(d.insuranceNote),
          serviceAreaNote: blankToNull(d.serviceAreaNote),
          areas: row.territories.filter((t) => t.territory.status !== "INACTIVE").map((t) => t.territory.name),
        }
      : null,
  };
}

// ---- search input ---------------------------------------------------------

const slugParam = z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/**
 * What a visitor may ask for. There is no sort field: results are always newest first.
 * Unknown parameters are ignored. A list value (?q=a&q=b) fails, because it is not a string.
 */
export const searchParamsSchema = z.object({
  q: z.string().trim().max(MAX_PUBLIC_QUERY_LENGTH).optional(),
  category: slugParam.optional(),
  seller: slugParam.optional(),
  type: z.enum(LISTING_TYPES).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
});
export type SearchParams = z.infer<typeof searchParamsSchema>;

export type RawQuery = Record<string, string | string[] | undefined>;

function emptyToUndefined(query: RawQuery): RawQuery {
  const out: RawQuery = {};
  for (const [k, v] of Object.entries(query)) if (v !== "") out[k] = v;
  return out;
}

export function parseSearchParams(query: RawQuery): { ok: true; value: SearchParams } | { ok: false } {
  const r = searchParamsSchema.safeParse(emptyToUndefined(query));
  return r.success ? { ok: true, value: r.data } : { ok: false };
}

/** For pages: a bad value never breaks the page, it just falls back to the plain listing. */
export function lenientSearchParams(query: RawQuery): SearchParams {
  const strict = parseSearchParams(query);
  if (strict.ok) return strict.value;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const q = (first(query.q) ?? "").trim().slice(0, MAX_PUBLIC_QUERY_LENGTH);
  const parts: RawQuery = { q: q || undefined };
  for (const key of ["category", "seller", "type", "page"] as const) {
    const one = searchParamsSchema.shape[key].safeParse(first(query[key]) === "" ? undefined : first(query[key]));
    if (one.success && one.data !== undefined) parts[key] = String(one.data);
  }
  const retry = searchParamsSchema.safeParse(parts);
  return retry.success ? retry.data : {};
}

export function queryString(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? "?" + s : "";
}

export function totalPages(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function resultCountText(total: number, q: string | undefined): string {
  const what = total === 1 ? "1 listing" : total + " listings";
  return q ? what + ' for "' + q + '"' : what;
}

// ---- JSON-LD --------------------------------------------------------------

/** Cents as a decimal string without floats: 1800 becomes "18.00". */
export function centsToDecimal(cents: number): string {
  return Math.trunc(cents / 100) + "." + String(cents % 100).padStart(2, "0");
}

/**
 * JSON for a <script type="application/ld+json"> tag. "<" is escaped so no text in a
 * listing can close the tag, and the line separators that break older parsers are too.
 */
export function safeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function listingJsonLd(l: PublicListing, origin: string): Record<string, unknown> {
  const url = origin + "/market/l/" + l.slug;
  const offer =
    l.minCents === l.maxCents
      ? { "@type": "Offer", price: centsToDecimal(l.minCents), priceCurrency: "USD", url }
      : { "@type": "AggregateOffer", lowPrice: centsToDecimal(l.minCents), highPrice: centsToDecimal(l.maxCents), priceCurrency: "USD", url };
  const base = {
    "@context": "https://schema.org",
    name: l.title,
    description: l.description.slice(0, 5000),
    url,
    ...(l.images.length > 0 ? { image: l.images } : {}),
    category: l.category.name,
  };
  if (l.type === "SERVICE") {
    return {
      ...base,
      "@type": "Service",
      provider: { "@type": "Organization", name: l.seller.displayName, url: origin + "/market/s/" + l.seller.slug },
      ...(l.service && l.service.areas.length > 0 ? { areaServed: l.service.areas } : {}),
      offers: offer,
    };
  }
  return {
    ...base,
    "@type": "Product",
    brand: { "@type": "Brand", name: l.seller.displayName },
    offers: { ...offer, availability: l.stock.state === "out" ? "https://schema.org/OutOfStock" : "https://schema.org/InStock" },
  };
}
