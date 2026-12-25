// Listing rules: status changes, stock, prices and media links. Pure: no imports.

export type ListingTypeName = "GOODS_PHYSICAL" | "GOODS_DIGITAL" | "SERVICE";
export type ListingStatusName = "DRAFT" | "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "UNPUBLISHED";
export type ListingAction = "submit" | "approve" | "reject" | "unpublish" | "republish";

export const LISTING_TYPES = ["GOODS_PHYSICAL", "GOODS_DIGITAL", "SERVICE"] as const satisfies readonly ListingTypeName[];
export const MIN_LISTING_PRICE_CENTS = 100;
export const MAX_LISTING_PRICE_CENTS = 1_000_000;
export const MAX_LISTING_TITLE = 120;
export const DEFAULT_VARIANT_LABEL = "Default";
export const MAX_LISTINGS_PER_SELLER = 200;
export const MAX_VARIANTS_PER_LISTING = 20;
export const MAX_MEDIA_PER_LISTING = 10;
/**
 * The only hosts a listing may link media from. next.config.js allows images
 * and video from these hosts and no others (img-src and media-src), so a link
 * anywhere else would save but never show. A test keeps the two lists in step.
 */
export const ALLOWED_MEDIA_HOSTS: readonly string[] = ["res.cloudinary.com"];
/** The host Preview points sellers to, because uploads are switched off there. */
export const PREVIEW_MEDIA_HOST = ALLOWED_MEDIA_HOSTS[0];

const ACTIONS: Record<ListingAction, { from: ListingStatusName; to: ListingStatusName }> = {
  submit: { from: "DRAFT", to: "PENDING_REVIEW" },
  approve: { from: "PENDING_REVIEW", to: "APPROVED" },
  reject: { from: "PENDING_REVIEW", to: "REJECTED" },
  unpublish: { from: "APPROVED", to: "UNPUBLISHED" },
  republish: { from: "UNPUBLISHED", to: "APPROVED" },
};

export type ListingActor = "SELLER" | "ADMIN";
/** Who took the listing off the shop. Null on rows from before this was recorded, which count as the seller. */
export type UnpublishedBy = ListingActor | null;

/** What each side may do. Approving and rejecting are only for admins; submitting is only for sellers. */
const ALLOWED: Record<ListingActor, readonly ListingAction[]> = {
  SELLER: ["submit", "unpublish", "republish"],
  ADMIN: ["approve", "reject", "unpublish", "republish"],
};

/**
 * The status after an action, or null when the action isn't allowed from here
 * or by this person. A seller can't bring back a listing an admin took down.
 */
export function nextListingStatus(from: ListingStatusName, action: ListingAction, who: { by: ListingActor; unpublishedBy: UnpublishedBy }): ListingStatusName | null {
  if (!ALLOWED[who.by].includes(action)) return null;
  const step = ACTIONS[action];
  if (step.from !== from) return null;
  if (action === "republish" && who.by === "SELLER" && who.unpublishedBy === "ADMIN") return null;
  return step.to;
}

/** The columns to write when a listing comes off the shop. Reason is kept for admin takedowns. */
export function unpublishRecord(by: ListingActor, reason: string | null, now: Date) {
  return { unpublishedBy: by, unpublishedAt: now, unpublishReason: by === "ADMIN" ? reason : null };
}

/** The same columns once the listing is no longer unpublished. */
export const CLEARED_UNPUBLISH = { unpublishedBy: null, unpublishedAt: null, unpublishReason: null } as const;

/** Changes to these need a fresh review. "price" includes variant prices. A new category changes which commercial terms apply. */
export const MATERIAL_FIELDS = ["title", "price", "description", "media", "type", "category"] as const;
export type MaterialField = (typeof MATERIAL_FIELDS)[number];

/**
 * The status after a saved edit, or null when the listing can't be edited now.
 * A material edit to an unpublished listing goes back to DRAFT. Otherwise a
 * seller could unpublish, rewrite and republish without a review. A listing an
 * admin took down can't be edited by the seller at all.
 */
export function statusAfterEdit(from: ListingStatusName, material: readonly MaterialField[], unpublishedBy: UnpublishedBy): ListingStatusName | null {
  if (from === "PENDING_REVIEW") return null;
  // An admin takedown stays as it is until an admin reinstates it.
  if (from === "UNPUBLISHED" && unpublishedBy === "ADMIN") return null;
  if (from === "REJECTED") return "DRAFT";
  if (material.length === 0) return from;
  if (from === "APPROVED") return "PENDING_REVIEW";
  return "DRAFT";
}

export interface ListingContent {
  type: ListingTypeName;
  title: string;
  description: string;
  categoryId: string;
  priceCents: number;
  variants: { id?: string | null; priceCents: number | null }[];
  media: { kind: string; url: string }[];
}

const mediaKey = (c: ListingContent) => JSON.stringify(c.media.map((m) => m.kind + " " + m.url).sort());
/** Only variants with their own price count, so adding one at the base price is not a price change. */
const priceKey = (c: ListingContent) =>
  JSON.stringify([c.priceCents, c.variants.filter((v) => v.priceCents !== null).map((v) => (v.id ?? "new") + " " + v.priceCents).sort()]);

/** Which material fields differ. Reordering the same media is not a change. */
export function changedMaterialFields(before: ListingContent, after: ListingContent): MaterialField[] {
  const changed: Record<MaterialField, boolean> = {
    title: before.title !== after.title,
    price: priceKey(before) !== priceKey(after),
    description: before.description !== after.description,
    media: mediaKey(before) !== mediaKey(after),
    type: before.type !== after.type,
    category: before.categoryId !== after.categoryId,
  };
  return MATERIAL_FIELDS.filter((f) => changed[f]);
}

/** Only physical goods are counted. */
export function tracksStock(type: ListingTypeName): boolean {
  return type === "GOODS_PHYSICAL";
}

/** Returns a message when the stock numbers can't be stored, otherwise null. Null stock means unlimited. */
export function stockProblem(type: ListingTypeName, stockQty: number | null, reservedQty = 0): string | null {
  if (!Number.isSafeInteger(reservedQty) || reservedQty < 0) return "Reserved stock can't be below zero.";
  if (stockQty === null) return null;
  if (!tracksStock(type)) return "Services and digital goods don't have a stock count. Leave it blank.";
  if (!Number.isSafeInteger(stockQty) || stockQty < 0) return "Stock must be a whole number, zero or more.";
  if (stockQty < reservedQty) return "Stock can't be lower than the number already reserved (" + reservedQty + ").";
  return null;
}

/** Null means unlimited. */
export function availableQty(v: { stockQty: number | null; reservedQty: number }): number | null {
  return v.stockQty === null ? null : Math.max(0, v.stockQty - v.reservedQty);
}

export interface VariantInput {
  label: string;
  sku: string | null;
  priceCents: number | null;
  stockQty: number | null;
  active: boolean;
}

/** Goods always have at least one variant. Services may have none. */
export function withDefaultVariant<T extends VariantInput>(type: ListingTypeName, variants: T[]): (T | VariantInput)[] {
  if (type === "SERVICE" || variants.length > 0) return variants;
  return [{ label: DEFAULT_VARIANT_LABEL, sku: null, priceCents: null, stockQty: null, active: true }];
}

/** Returns a message when a media link can't be used, otherwise null. */
export function mediaUrlProblem(value: string, opts: { preview: boolean }): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a full link.";
  }
  if (url.protocol !== "https:") return "The link must start with https://";
  if (url.username || url.password) return "The link can't include a username or password.";
  if (!ALLOWED_MEDIA_HOSTS.includes(url.hostname) || url.port !== "") {
    return opts.preview
      ? "On the Preview site, use a link from " + PREVIEW_MEDIA_HOST + "."
      : "Use a link from our image host (" + ALLOWED_MEDIA_HOSTS.join(", ") + "). Other sites' pictures can't be shown.";
  }
  return null;
}
