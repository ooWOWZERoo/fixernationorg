// Builds the public listing search. listing-search.ts runs it.
import type { Prisma } from "@prisma/client";
import type { ListingTypeName } from "./listing-rules";
import { clampInt } from "./money";

export const MAX_SEARCH_PAGE_SIZE = 24;
const MAX_QUERY_LENGTH = 100;
const MAX_WORDS = 8;

export interface ListingSearch {
  q?: string | null;
  categoryId?: string | null;
  /** A category and its open subcategories. Wins over categoryId when both are given. */
  categoryIds?: string[] | null;
  type?: ListingTypeName | null;
  sellerId?: string | null;
  page?: number;
  pageSize?: number;
  /** Test sellers stay out unless the caller says otherwise (see testSellersVisible). */
  includeTestSellers?: boolean;
}

/** Prisma passes % and _ through to LIKE as wildcards, so a search for "50%" would match too much. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

/**
 * Approved listings from active sellers in open categories only. Suspending a seller
 * or closing a category hides their listings here at query time and changes nothing
 * stored. Every word must appear in the title or the description.
 */
export function listingSearchWhere(s: ListingSearch): Prisma.MarketListingWhereInput {
  const words = (s.q ?? "").slice(0, MAX_QUERY_LENGTH).trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  return {
    status: "APPROVED",
    seller: s.includeTestSellers ? { status: "ACTIVE" } : { status: "ACTIVE", isTest: false },
    category: { active: true, OR: [{ parentId: null }, { parent: { active: true } }] },
    ...(s.categoryIds ? { categoryId: { in: s.categoryIds } } : s.categoryId ? { categoryId: s.categoryId } : {}),
    ...(s.type ? { type: s.type } : {}),
    ...(s.sellerId ? { sellerId: s.sellerId } : {}),
    ...(words.length > 0
      ? {
          AND: words.map((w) => {
            const match = { contains: escapeLike(w), mode: "insensitive" as const };
            return { OR: [{ title: match }, { description: match }] };
          }),
        }
      : {}),
  };
}

export function listingSearchPage(s: ListingSearch): { page: number; pageSize: number; skip: number } {
  const whole = (v: number | undefined, fallback: number) => (v !== undefined && Number.isFinite(v) ? v : fallback);
  const page = clampInt(whole(s.page, 1), 1, 10_000);
  const pageSize = clampInt(whole(s.pageSize, MAX_SEARCH_PAGE_SIZE), 1, MAX_SEARCH_PAGE_SIZE);
  return { page, pageSize, skip: (page - 1) * pageSize };
}
