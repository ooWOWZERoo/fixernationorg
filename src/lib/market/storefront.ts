// Database side of the public storefront: the queries behind /market, its category, listing
// and seller pages, and /api/market/search. Rules and wording are in storefront-core.ts.
import type { GetServerSidePropsContext, NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { normalizeStateAbbr } from "@/lib/us-states";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { loadBookingOffer, type BookingOffer } from "./booking-offer";
import { loadSellerBadges } from "./credentials";
import type { Badge } from "./credential-rules";
import { isBookingEnabled, isCheckoutEnabled, isMarketLinkShown, marketEnv } from "./flags";
import { isRehearsalActive, rehearsalDecision } from "./rehearsal";
import { listingSearchWhere, type ListingSearch } from "./listing-search-core";
import { getGateway } from "./gateway";
import { searchListings } from "./listings";
import { freeHeldStock, freeHeldTimes } from "./reservations";
import { readRule } from "./rules";
import { DETAIL_SELECT, SELLER_SELECT } from "./storefront-select";
import {
  SEARCH_RATE_LIMIT, robotsContent, safeImageUrl, siteOrigin, testSellersVisible, toPublicCard, toPublicListing, totalPages,
  buyAction, toCartOptions, type CartOption, type PublicCard, type PublicListing, type SearchParams,
} from "./storefront-core";

type Req = GetServerSidePropsContext["req"] | NextApiRequest;
type Res = GetServerSidePropsContext["res"] | NextApiResponse;

/** The session is only looked up on production, where it decides whether test sellers show. */
export async function showTestSellers(req: Req, res: Res): Promise<boolean> {
  const env = marketEnv();
  if (testSellersVisible(env, false)) return true;
  const session = await getServerSession(req, res, authOptions);
  return testSellersVisible(env, ["ADMIN", "SUPER_ADMIN"].includes(session?.user?.adminRole ?? ""));
}

/** True when this visitor has used up their searches for the minute. Counts per IP address. */
export async function searchLimited(req: Req): Promise<boolean> {
  const rl = await checkRateLimit("market-search:" + getClientIp(req as NextApiRequest), SEARCH_RATE_LIMIT.max, SEARCH_RATE_LIMIT.windowMs);
  return !rl.allowed;
}

const OPEN_CATEGORY = { active: true, OR: [{ parentId: null }, { parent: { active: true } }] };

export interface SearchResults {
  cards: PublicCard[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
}

const NONE: SearchResults = { cards: [], total: 0, page: 1, pageSize: 24, pages: 1 };

async function runSearch(search: ListingSearch): Promise<SearchResults> {
  const r = await searchListings(search);
  return { cards: r.listings.map(toPublicCard), total: r.total, page: r.page, pageSize: r.pageSize, pages: totalPages(r.total, r.pageSize) };
}

/** A category and its open subcategories, or null when it is closed or does not exist. */
async function openCategory(slug: string) {
  return db.marketCategory.findFirst({
    where: { slug, ...OPEN_CATEGORY },
    select: {
      id: true, name: true, slug: true,
      parent: { select: { name: true, slug: true } },
      children: { where: { active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, slug: true } },
    },
  });
}

/** Search by the slugs a visitor can type. An unknown or closed category or seller finds nothing. */
export async function searchPublic(params: SearchParams, includeTestSellers: boolean, pageSize?: number): Promise<SearchResults> {
  let categoryIds: string[] | undefined;
  if (params.category) {
    const c = await openCategory(params.category);
    if (!c) return NONE;
    categoryIds = [c.id, ...c.children.map((k) => k.id)];
  }
  let sellerId: string | undefined;
  if (params.seller) {
    const s = await db.seller.findFirst({ where: { slug: params.seller, status: "ACTIVE", ...(includeTestSellers ? {} : { isTest: false }) }, select: { id: true } });
    if (!s) return NONE;
    sellerId = s.id;
  }
  return runSearch({ q: params.q, type: params.type, page: params.page, pageSize, categoryIds, sellerId, includeTestSellers });
}

export interface PageMeta {
  robots: string;
  origin: string;
}

/** Robots tag and site address for a page. The same robots value goes out as a header. */
export async function pageMeta(res: Res, showsTestSeller: boolean): Promise<PageMeta> {
  const robots = robotsContent(marketEnv(), await isMarketLinkShown(), showsTestSeller);
  res.setHeader("X-Robots-Tag", robots);
  return { robots, origin: siteOrigin({ appUrl: process.env.NEXT_PUBLIC_APP_URL, authUrl: process.env.NEXTAUTH_URL }) };
}

export async function loadHome(includeTestSellers: boolean) {
  const [categories, newest] = await Promise.all([
    db.marketCategory.findMany({ where: { active: true, parentId: null }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { name: true, slug: true } }),
    runSearch({ includeTestSellers, pageSize: 12 }),
  ]);
  return { categories, newest: newest.cards };
}

export async function loadCategory(slug: string, params: SearchParams, includeTestSellers: boolean) {
  const category = await openCategory(slug);
  if (!category) return null;
  const results = await runSearch({
    q: params.q, type: params.type, page: params.page, includeTestSellers,
    categoryIds: [category.id, ...category.children.map((k) => k.id)],
  });
  return {
    category: { name: category.name, slug: category.slug, parent: category.parent, children: category.children.map((k) => ({ name: k.name, slug: k.slug })) },
    results,
  };
}

/** Checked-credential badges for a service listing, worded for the states it is offered in. Other listings never show one. */
async function listingBadges(slug: string): Promise<Badge[]> {
  const row = await db.marketListing.findUnique({
    where: { slug },
    select: { type: true, seller: { select: { id: true, timezone: true } }, territories: { select: { territory: { select: { state: true, status: true } } } } },
  });
  if (!row || row.type !== "SERVICE") return [];
  const areas = row.territories.map((t) => t.territory).filter((t) => t.status !== "INACTIVE");
  const known = areas.map((t) => normalizeStateAbbr(t.state));
  return loadSellerBadges(row.seller.id, row.seller.timezone, { states: [...new Set(known.filter((s): s is string => s !== null))], unknownAreas: known.filter((s) => s === null).length });
}

/**
 * What a service page needs for its Book button. Times held by overdue checkouts are freed first, once Stripe has closed
 * them. `gaveUp` is a buyer back from the payment page: theirs is closed too, so their own time shows as open again.
 */
async function bookingFor(slug: string, visit: { req: Req; res: Res; gaveUp: boolean }): Promise<{ booking: BookingOffer | null; bookingNote: string | null }> {
  const userId = (await getServerSession(visit.req, visit.res, authOptions))?.user?.id ?? null;
  const { offer, note } = await loadBookingOffer(slug, userId);
  if (offer) {
    const { sellerId } = await db.marketListing.findUniqueOrThrow({ where: { id: offer.listingId }, select: { sellerId: true } });
    await freeHeldTimes({ bookingSellerId: sellerId, buyerId: visit.gaveUp ? userId : null, loadGateway: getGateway });
  }
  return { booking: offer, bookingNote: note };
}

/** In a rehearsal, only a listed buyer looking at a listed seller's item gets the buy button. Everyone else sees the page as it was. */
async function rehearsedFor(slug: string, visit: { req: Req; res: Res }): Promise<boolean> {
  if (!(await isRehearsalActive())) return false;
  const [session, row] = await Promise.all([
    getServerSession(visit.req, visit.res, authOptions),
    db.marketListing.findUnique({ where: { slug }, select: { sellerId: true } }),
  ]);
  return (await rehearsalDecision(session?.user?.id ?? null, row ? [row.sellerId] : []))?.allowed === true;
}

export async function loadListing(slug: string, includeTestSellers: boolean, visit: { req: Req; res: Res; gaveUp: boolean }): Promise<{ listing: PublicListing; isTestSeller: boolean; checkoutOpen: boolean; bookingOpen: boolean; cartOptions: CartOption[]; booking: BookingOffer | null; bookingNote: string | null; badges: Badge[] } | null> {
  const load = () => db.marketListing.findFirst({ where: { ...listingSearchWhere({ includeTestSellers }), slug }, select: DETAIL_SELECT });
  let row = await load();
  if (!row) return null;
  const [checkoutForAll, bookingOpen] = await Promise.all([isCheckoutEnabled(), isBookingEnabled()]);
  const checkoutOpen = checkoutForAll || (await rehearsedFor(slug, visit));
  const buy = buyAction(row.type, { checkoutOpen, bookingOpen });
  const inCart = buy.available && row.type !== "SERVICE";
  let cartOptions = inCart ? toCartOptions(row) : [];
  // A sold out item can't be put in a cart, so this page has to notice stock that an abandoned checkout still holds.
  const out = cartOptions.filter((o) => o.stock.state === "out").map((o) => o.variantId);
  if (out.length > 0 && (await freeHeldStock({ variantIds: out, buyerId: null, loadGateway: getGateway }))) {
    row = await load();
    if (!row) return null;
    cartOptions = toCartOptions(row);
  }
  return { listing: toPublicListing(row, row.type === "SERVICE" ? await readRule("cancelFreeHours") : null), isTestSeller: row.seller.isTest, checkoutOpen, bookingOpen, cartOptions, badges: await listingBadges(slug), ...(row.type === "SERVICE" && buy.available ? await bookingFor(slug, visit) : { booking: null, bookingNote: null }) };
}

export async function loadSeller(slug: string, params: SearchParams, includeTestSellers: boolean) {
  const seller = await db.seller.findFirst({ where: { slug, status: "ACTIVE", ...(includeTestSellers ? {} : { isTest: false }) }, select: SELLER_SELECT });
  if (!seller) return null;
  const results = await runSearch({ q: params.q, type: params.type, page: params.page, sellerId: seller.id, includeTestSellers });
  const badges = await loadSellerBadges(seller.id, seller.timezone);
  return { seller: { displayName: seller.displayName, slug: seller.slug, bio: seller.bio, logoUrl: safeImageUrl(seller.logoUrl) }, isTestSeller: seller.isTest, results, badges };
}
