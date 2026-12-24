import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { listingSearchPage, listingSearchWhere, type ListingSearch } from "./listing-search-core";
import { firstFreeSlug, slugFromTitle, slugSearchPrefix } from "./slug";

// Public fields only: no seller email, Stripe ids, terms, stock or reserved counts.
const CARD_SELECT = {
  id: true,
  type: true,
  title: true,
  slug: true,
  priceCents: true,
  currency: true,
  publishedAt: true,
  category: { select: { id: true, name: true, slug: true } },
  seller: { select: { id: true, displayName: true, slug: true } },
  media: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 1, select: { kind: true, url: true } },
} satisfies Prisma.MarketListingSelect;

export type ListingCard = Prisma.MarketListingGetPayload<{ select: typeof CARD_SELECT }>;

/** Public search. Newest first. */
export async function searchListings(search: ListingSearch): Promise<{ listings: ListingCard[]; total: number; page: number; pageSize: number }> {
  const where = listingSearchWhere(search);
  const { page, pageSize, skip } = listingSearchPage(search);
  const [total, listings] = await Promise.all([
    db.marketListing.count({ where }),
    db.marketListing.findMany({
      where,
      orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      skip,
      take: pageSize,
      select: CARD_SELECT,
    }),
  ]);
  return { listings, total, page, pageSize };
}

/**
 * A web address no other listing uses right now. Two saves at once can still pick
 * the same one, so the caller must retry when the unique constraint refuses it.
 */
export async function freeListingSlug(title: string, client: Pick<Prisma.TransactionClient, "marketListing"> = db): Promise<string> {
  const base = slugFromTitle(title, "listing");
  const rows = await client.marketListing.findMany({ where: { slug: { startsWith: slugSearchPrefix(base) } }, select: { slug: true } });
  return firstFreeSlug(base, new Set(rows.map((r) => r.slug)));
}

/** The same for categories. */
export async function freeCategorySlug(name: string, client: Pick<Prisma.TransactionClient, "marketCategory"> = db): Promise<string> {
  const base = slugFromTitle(name, "category");
  const rows = await client.marketCategory.findMany({ where: { slug: { startsWith: slugSearchPrefix(base) } }, select: { slug: true } });
  return firstFreeSlug(base, new Set(rows.map((r) => r.slug)));
}
