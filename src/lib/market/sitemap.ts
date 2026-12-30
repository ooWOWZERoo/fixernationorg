// The marketplace pages search engines may list. Empty unless the header link is on and the marketplace is open.
import type { MarketDocument } from "@prisma/client";
import { db } from "@/lib/db";
import { latestProhibitedPolicy, latestProtection } from "./documents";
import { isDraftLabelled } from "./draft-label";
import { isMarketLinkShown } from "./flags";
import { listingSearchWhere } from "./listing-search-core";

const MAX_LISTINGS = 20_000;

/** A draft-labelled text can be read on Preview, but it's never listed. */
const documentPath = (path: string, doc: MarketDocument | null) => (doc && !isDraftLabelled(doc.body) && !isDraftLabelled(doc.title) ? [{ path, lastmod: doc.updatedAt }] : []);

/** Never a test seller, and nothing a visitor couldn't open. */
export async function marketSitemapPaths(): Promise<{ path: string; lastmod?: Date }[]> {
  if (!(await isMarketLinkShown())) return [];
  const [categories, listings, sellers, protection, prohibited] = await Promise.all([
    db.marketCategory.findMany({ where: { active: true, OR: [{ parentId: null }, { parent: { active: true } }] }, select: { slug: true, updatedAt: true } }),
    db.marketListing.findMany({ where: listingSearchWhere({ includeTestSellers: false }), orderBy: { updatedAt: "desc" }, take: MAX_LISTINGS, select: { slug: true, updatedAt: true } }),
    db.seller.findMany({ where: { status: "ACTIVE", isTest: false }, select: { slug: true, updatedAt: true } }),
    latestProtection(),
    latestProhibitedPolicy(),
  ]);
  return [
    { path: "/market" },
    ...documentPath("/market/protection", protection),
    ...documentPath("/market/prohibited-items", prohibited),
    ...categories.map((c) => ({ path: "/market/c/" + c.slug, lastmod: c.updatedAt })),
    ...listings.map((l) => ({ path: "/market/l/" + l.slug, lastmod: l.updatedAt })),
    ...sellers.map((s) => ({ path: "/market/s/" + s.slug, lastmod: s.updatedAt })),
  ];
}
