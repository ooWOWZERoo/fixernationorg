// The only columns the public storefront reads. Pure (type imports only), so a test can check
// this list against a deny-list. Nothing here is passed to a page as it is: storefront-core.ts
// copies the safe fields one by one.
import type { Prisma } from "@prisma/client";

/** No seller email, Stripe ids, terms, stock or reserved counts, and no ids at all. */
export const CARD_SELECT = {
  type: true,
  title: true,
  slug: true,
  priceCents: true,
  category: { select: { name: true, slug: true } },
  seller: { select: { displayName: true, slug: true } },
  media: { where: { kind: "IMAGE" }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 1, select: { url: true } },
  variants: { where: { active: true }, select: { priceCents: true } },
} satisfies Prisma.MarketListingSelect;

/**
 * Stock and reserved counts are read here only so the mapper can turn them into "In stock",
 * "Only 3 left" or "Sold out". Both are dropped before the page sees anything.
 * An option's id is passed on only when it can go in the cart (toCartOptions). A service's id is read apart
 * from this, and only when it can be booked (booking-offer.ts).
 * seller.isTest is read for the robots tag only and is dropped too.
 */
export const DETAIL_SELECT = {
  type: true,
  title: true,
  slug: true,
  description: true,
  priceCents: true,
  currency: true,
  handlingDays: true,
  returnsAccepted: true,
  returnWindowDays: true,
  returnShippingPaidBy: true,
  restockingFeeBps: true,
  returnNote: true,
  category: { select: { name: true, slug: true, parent: { select: { name: true, slug: true } } } },
  seller: { select: { displayName: true, slug: true, bio: true, logoUrl: true, isTest: true } },
  media: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { kind: true, url: true } },
  shippingProfile: { select: { flatRateCents: true, freeOverCents: true, handlingDays: true } },
  variants: { where: { active: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, label: true, priceCents: true, stockQty: true, reservedQty: true } },
  serviceDetail: {
    select: { durationMinutes: true, depositBps: true, cancelFreeHours: true, cancelPolicyNote: true, leadTimeHours: true, licenseNote: true, insuranceNote: true, serviceAreaNote: true },
  },
  territories: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { territory: { select: { name: true, status: true } } } },
} satisfies Prisma.MarketListingSelect;

export const SELLER_SELECT = {
  id: true,
  displayName: true,
  slug: true,
  bio: true,
  logoUrl: true,
  isTest: true,
  timezone: true,
} satisfies Prisma.SellerSelect;
