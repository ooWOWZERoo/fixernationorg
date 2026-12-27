// A seller's own listings: create, save, submit, unpublish, stock, service areas.
// Every query is scoped by the seller's id, so another seller's listing is a 404.
// Each change takes a per-listing lock (see listingLock) and writes its audit row
// in the same transaction.
import { Prisma, type ListingStatus, type MarketListing } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { MarketRuleError } from "./errors";
import { isSimulatedGateway } from "./connect";
import { closedKinds } from "./credential-policy";
import { missingCredentialKinds, missingCredentialMessage, uncoveredLicenseStates, type CredentialKind, type MissingDetail } from "./credential-rules";
import { latestSellerAgreement } from "./documents";
import { returnColumns, type ListingInput } from "./listing-input";
import { goLiveProblems } from "./listing-gate";
import {
  CLEARED_UNPUBLISH, MAX_LISTINGS_PER_SELLER, changedMaterialFields, nextListingStatus, statusAfterEdit, stockProblem, tracksStock, unpublishRecord, withDefaultVariant,
  type ListingContent, type ListingTypeName,
} from "./listing-rules";
import { lockListingVariants, setVariantStock } from "./listing-stock";
import { agreementState, connectView } from "./onboarding";
import { ruleAuditMetadata } from "./prohibited-match";
import { returnTermsOf } from "./return-terms";
import type { SellerContext } from "./seller-access";
import { firstFreeSlug, slugFromTitle, slugSearchPrefix } from "./slug";

export interface Who {
  ctx: SellerContext;
  ip: string | null;
}

export const LISTING_INCLUDE = {
  category: { select: { id: true, name: true } },
  shippingProfile: { select: { id: true, name: true } },
  variants: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
  media: { orderBy: [{ sortOrder: "asc" }, { id: "asc" }] },
  serviceDetail: true,
  territories: { include: { territory: { select: { id: true, name: true, scope: true, state: true } } }, orderBy: { createdAt: "asc" } },
} satisfies Prisma.MarketListingInclude;

export type ListingRow = Prisma.MarketListingGetPayload<{ include: typeof LISTING_INCLUDE }>;

/** Every status change takes this lock first: the seller's own (here) and moderation's (moderation.ts). */
export function listingLock(tx: Prisma.TransactionClient, listingId: string): Promise<unknown> {
  return tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-listing:" + listingId}))`;
}
const sellerLock = (tx: Prisma.TransactionClient, sellerId: string) =>
  tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${"market-seller-listings:" + sellerId}))`;

const notFound = () => new MarketRuleError("listing_not_found", "That listing doesn't exist.", 404);
const takenDown = () =>
  new MarketRuleError("listing_taken_down", "Fixer Nation took this listing down, so it can't be changed or put back from your side. Contact us if you'd like it reviewed again.", 409);
const isTakenDown = (row: { status: string; unpublishedBy: string | null }) => row.status === "UNPUBLISHED" && row.unpublishedBy === "ADMIN";
const TX = { timeout: 20_000, maxWait: 10_000 };

async function loadScoped(tx: Prisma.TransactionClient, sellerId: string, id: string): Promise<ListingRow> {
  const row = await tx.marketListing.findFirst({ where: { id, sellerId }, include: LISTING_INCLUDE });
  if (!row) throw notFound();
  return row;
}

export async function getListing(sellerId: string, id: string): Promise<ListingRow | null> {
  return db.marketListing.findFirst({ where: { id, sellerId }, include: LISTING_INCLUDE });
}

const contentOf = (row: ListingRow): ListingContent => ({
  type: row.type,
  title: row.title,
  description: row.description,
  categoryId: row.categoryId,
  priceCents: row.priceCents,
  variants: row.variants.map((v) => ({ id: v.id, priceCents: v.priceCents })),
  media: row.media.map((m) => ({ kind: m.kind, url: m.url })),
});

/** Checks the ids in a request against what this seller may use. */
async function checkRefs(tx: Prisma.TransactionClient, sellerId: string, input: ListingInput): Promise<void> {
  if (input.taxCode !== null) throw new MarketRuleError("tax_code_not_allowed", "Tax codes are set by Fixer Nation, not by sellers.", 400);
  const category = await tx.marketCategory.findUnique({ where: { id: input.categoryId }, select: { active: true, parent: { select: { active: true } } } });
  if (!category || !category.active || (category.parent !== null && !category.parent.active)) throw new MarketRuleError("category_invalid", "Pick a category from the list.", 400);
  if (input.shippingProfileId !== null) {
    if (input.type !== "GOODS_PHYSICAL") throw new MarketRuleError("shipping_not_allowed", "Only physical goods ship.", 400);
    const profile = await tx.shippingProfile.findFirst({ where: { id: input.shippingProfileId, sellerId }, select: { id: true } });
    if (!profile) throw new MarketRuleError("shipping_invalid", "Pick one of your own shipping profiles.", 400);
  }
}

const mediaRows = (input: ListingInput) => input.media.map((m, i) => ({ kind: m.kind, url: m.url, sortOrder: i }));

function isSlugClash(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002" && JSON.stringify(err.meta ?? {}).includes("slug");
}

export async function createListing(who: Who, input: ListingInput): Promise<ListingRow> {
  const { ctx, ip } = who;
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        await sellerLock(tx, ctx.seller.id);
        const count = await tx.marketListing.count({ where: { sellerId: ctx.seller.id } });
        if (count >= MAX_LISTINGS_PER_SELLER) {
          throw new MarketRuleError("listing_limit", "You've reached the limit of " + MAX_LISTINGS_PER_SELLER + " listings. Delete a draft or contact us.", 409);
        }
        await checkRefs(tx, ctx.seller.id, input);
        const base = slugFromTitle(input.title, "listing");
        const taken = await tx.marketListing.findMany({ where: { slug: { startsWith: slugSearchPrefix(base) } }, select: { slug: true } });
        const slug = firstFreeSlug(base, new Set(taken.map((t) => t.slug)));
        const variants = withDefaultVariant(input.type, input.variants);
        const created = await tx.marketListing.create({
          data: {
            sellerId: ctx.seller.id,
            type: input.type,
            title: input.title,
            slug,
            description: input.description,
            categoryId: input.categoryId,
            priceCents: input.priceCents,
            handlingDays: input.handlingDays,
            shippingProfileId: input.shippingProfileId,
            ...returnColumns(input),
            variants: { create: variants.map((v) => ({ label: v.label, sku: v.sku, priceCents: v.priceCents, stockQty: v.stockQty, active: v.active })) },
            media: { create: mediaRows(input) },
            ...(input.type === "SERVICE" && input.service ? { serviceDetail: { create: input.service } } : {}),
          },
          include: LISTING_INCLUDE,
        });
        await marketAuditTx(tx, "market.listing.created", {
          actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: created.id, ip,
          metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, type: created.type, variantCount: created.variants.length, mediaCount: created.media.length },
        });
        return created;
      }, TX);
    } catch (err) {
      if (isSlugClash(err) && attempt < 3) continue;
      throw err;
    }
  }
}

export interface SaveResult {
  listing: ListingRow;
  fromStatus: ListingStatus;
  material: string[];
}

export async function saveListing(who: Who, id: string, input: ListingInput): Promise<SaveResult> {
  const { ctx, ip } = who;
  return db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const before = await loadScoped(tx, ctx.seller.id, id);
    if (before.status === "PENDING_REVIEW") {
      throw new MarketRuleError("listing_in_review", "This listing is waiting for review. You can change it once we've decided.", 409);
    }
    await checkRefs(tx, ctx.seller.id, input);

    const known = new Set(before.variants.map((v) => v.id));
    const keep = new Set<string>();
    for (const v of input.variants) {
      if (v.id !== undefined && (!known.has(v.id) || keep.has(v.id))) throw new MarketRuleError("variant_invalid", "One of the options doesn't belong to this listing.", 400);
      if (v.id !== undefined) keep.add(v.id);
    }

    // Saved without any options, a goods listing keeps the ones it has. Services can have none.
    const keepAll = input.type !== "SERVICE" && input.variants.length === 0 && before.variants.length > 0;
    const material = changedMaterialFields(contentOf(before), {
      type: input.type, title: input.title, description: input.description, categoryId: input.categoryId, priceCents: input.priceCents,
      variants: keepAll ? before.variants.map((v) => ({ id: v.id, priceCents: v.priceCents })) : input.variants.map((v) => ({ id: v.id ?? null, priceCents: v.priceCents })),
      media: input.media,
    });
    const status = statusAfterEdit(before.status, material, before.unpublishedBy);
    if (status === null) throw isTakenDown(before) ? takenDown() : new MarketRuleError("listing_in_review", "This listing can't be changed right now.", 409);

    // The status guard means a decision made while this save ran is never overwritten.
    const moved = await tx.marketListing.updateMany({
      where: { id, sellerId: ctx.seller.id, status: before.status },
      data: {
        type: input.type, title: input.title, description: input.description, categoryId: input.categoryId, priceCents: input.priceCents,
        handlingDays: input.handlingDays, shippingProfileId: input.shippingProfileId, status, ...returnColumns(input),
        ...(before.status === "UNPUBLISHED" && status !== "UNPUBLISHED" ? CLEARED_UNPUBLISH : {}),
      },
    });
    if (moved.count !== 1) throw new MarketRuleError("listing_changed", "This listing changed while you were editing. Reload it and try again.", 409);

    const stockFor = { sellerId: ctx.seller.id, listingId: id };
    await lockListingVariants(tx, id);
    if (keepAll) {
      if (!tracksStock(input.type)) for (const v of before.variants) await setVariantStock(tx, { ...stockFor, variantId: v.id }, null);
    } else {
      const toRemove = before.variants.filter((v) => !keep.has(v.id));
      if (toRemove.length > 0) {
        const removed = await tx.marketListingVariant.deleteMany({ where: { id: { in: toRemove.map((v) => v.id) }, listingId: id, reservedQty: 0, orderLines: { none: {} } } });
        if (removed.count !== toRemove.length) {
          throw new MarketRuleError("variant_reserved", "An option you removed is part of an order. Turn it off instead of removing it.", 409);
        }
      }
      for (const v of withDefaultVariant(input.type, input.variants)) {
        const existingId = "id" in v ? v.id : undefined;
        if (existingId === undefined) {
          await tx.marketListingVariant.create({ data: { listingId: id, label: v.label, sku: v.sku, priceCents: v.priceCents, stockQty: v.stockQty, active: v.active } });
          continue;
        }
        await tx.marketListingVariant.updateMany({ where: { id: existingId, listingId: id }, data: { label: v.label, sku: v.sku, priceCents: v.priceCents, active: v.active } });
        if (!(await setVariantStock(tx, { ...stockFor, variantId: existingId }, v.stockQty))) {
          throw new MarketRuleError("stock_below_reserved", "\u201c" + v.label + "\u201d: stock can't be lower than what's already reserved for orders.", 409);
        }
      }
    }

    const mediaChanged = JSON.stringify(before.media.map((m) => [m.kind, m.url])) !== JSON.stringify(input.media.map((m) => [m.kind, m.url]));
    if (mediaChanged) {
      await tx.marketListingMedia.deleteMany({ where: { listingId: id } });
      if (input.media.length > 0) await tx.marketListingMedia.createMany({ data: mediaRows(input).map((m) => ({ ...m, listingId: id })) });
    }

    if (input.type === "SERVICE" && input.service) {
      await tx.serviceListingDetail.upsert({ where: { listingId: id }, create: { listingId: id, ...input.service }, update: input.service });
    } else {
      await tx.serviceListingDetail.deleteMany({ where: { listingId: id } });
    }
    if (input.type !== "SERVICE") await tx.marketListingTerritory.deleteMany({ where: { listingId: id } });

    await marketAuditTx(tx, "market.listing.updated", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: id, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, fromStatus: before.status, toStatus: status, material },
    });
    return { listing: await loadScoped(tx, ctx.seller.id, id), fromStatus: before.status, material };
  }, TX);
}

/** Only a listing that was never reviewed or published can be removed. Anything else is kept for the record. */
export async function deleteListing(who: Who, id: string): Promise<void> {
  const { ctx, ip } = who;
  await db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadScoped(tx, ctx.seller.id, id);
    if ((row.status !== "DRAFT" && row.status !== "REJECTED") || row.publishedAt !== null) {
      throw new MarketRuleError("listing_not_deletable", "Only a draft that was never published can be deleted. Unpublish it instead.", 409);
    }
    const gone = await tx.marketListing.deleteMany({ where: { id, sellerId: ctx.seller.id, status: row.status, publishedAt: null } });
    if (gone.count !== 1) throw new MarketRuleError("listing_changed", "This listing changed. Reload it and try again.", 409);
    await marketAuditTx(tx, "market.listing.deleted", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: id, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, status: row.status },
    });
  }, TX);
}

/**
 * What this category asks for that the seller can't show, for every state given. A license has to be held in each one,
 * and a place whose state can't be read is never covered.
 */
async function credentialGap(
  client: Pick<Prisma.TransactionClient, "marketSellerCredential">,
  seller: { id: string; timezone: string },
  category: { requiresCredential: unknown; parent: { requiresCredential: unknown } | null },
  states: (string | null)[],
): Promise<{ missing: CredentialKind[]; detail: MissingDetail }> {
  const credentials = await client.marketSellerCredential.findMany({ where: { sellerId: seller.id, status: "VERIFIED" }, select: { kind: true, status: true, jurisdiction: true, expiresAt: true, verifiedAt: true } });
  const held = { timezone: seller.timezone, credentials };
  const now = new Date();
  const missing = missingCredentialKinds(held, category, now, { states });
  return { missing, detail: { states: uncoveredLicenseStates(held, now, { states }), closedKinds: await closedKinds(missing) } };
}

/**
 * Server-side go-live check for one listing. Used by submit, by moderation before an
 * approval or a reinstatement, and by the page to show what's missing. `submitting` also asks for
 * return terms: a listing from before they existed has none, and it can still be approved or put back.
 */
export async function listingReadiness(
  sellerId: string,
  listing: Pick<ListingRow, "type" | "priceCents" | "categoryId" | "serviceDetail" | "territories" | "media" | "shippingProfileId" | "returnsAccepted" | "returnWindowDays" | "returnShippingPaidBy" | "restockingFeeBps" | "returnNote">,
  client: Pick<Prisma.TransactionClient, "seller" | "marketCategory" | "marketSellerCredential"> = db,
  submitting = false,
): Promise<string[]> {
  const seller = await client.seller.findUnique({ where: { id: sellerId } });
  if (!seller) throw new MarketRuleError("seller_not_found", "That seller doesn't exist.", 404);
  const [agreement, category, simulatedGateway] = await Promise.all([
    latestSellerAgreement(),
    client.marketCategory.findUnique({ where: { id: listing.categoryId }, select: { active: true, requiresCredential: true, parent: { select: { active: true, requiresCredential: true } } } }),
    isSimulatedGateway(),
  ]);
  const gap = category ? await credentialGap(client, seller, category, listing.territories.map((t) => t.territory.state)) : null;
  const connect = connectView(seller);
  return goLiveProblems({
    sellerStatus: seller.status,
    agreement: agreementState(seller.agreementAcceptedVersion, agreement?.version ?? null),
    connect: connect.state,
    accountUnusable: seller.stripeSimulated && !simulatedGateway,
    categoryActive: category !== null && category.active && (category.parent === null || category.parent.active),
    type: listing.type,
    priceCents: listing.priceCents,
    depositBps: listing.serviceDetail?.depositBps ?? null,
    territoryCount: listing.territories.length,
    imageCount: listing.media.filter((m) => m.kind === "IMAGE").length,
    hasShippingProfile: listing.shippingProfileId !== null,
    returnTermsMissing: submitting && returnTermsOf(listing) === null,
    missingCredentials: gap?.missing,
    missingDetail: gap?.detail,
  });
}

/** For the seller's own pages: what's missing before the next step, which for a draft is sending it. */
export const listingProblems = (sellerId: string, row: ListingRow): Promise<string[]> => listingReadiness(sellerId, row, db, row.status === "DRAFT" || row.status === "REJECTED");

export type SubmitResult = { ok: true; listing: ListingRow } | { ok: false; problems: string[] };

export async function submitListing(who: Who, id: string): Promise<SubmitResult> {
  const { ctx, ip } = who;
  return db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadScoped(tx, ctx.seller.id, id);
    if (nextListingStatus(row.status, "submit", { by: "SELLER", unpublishedBy: row.unpublishedBy }) === null) {
      throw new MarketRuleError(
        "listing_not_submittable",
        row.status === "REJECTED" ? "Make your changes and save them first. Then you can send it back for review." : "Only a draft can be sent for review.",
        409,
      );
    }
    const problems = await listingReadiness(ctx.seller.id, row, tx, true);
    if (problems.length > 0) return { ok: false as const, problems };
    const moved = await tx.marketListing.updateMany({ where: { id, sellerId: ctx.seller.id, status: "DRAFT" }, data: { status: "PENDING_REVIEW", rejectionReason: null } });
    if (moved.count !== 1) throw new MarketRuleError("listing_changed", "This listing changed. Reload it and try again.", 409);
    await marketAuditTx(tx, "market.listing.submitted", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: id, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, type: row.type, ...ruleAuditMetadata(row) },
    });
    return { ok: true as const, listing: await loadScoped(tx, ctx.seller.id, id) };
  }, TX);
}

export async function unpublishListing(who: Who, id: string): Promise<ListingRow> {
  const { ctx, ip } = who;
  return db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadScoped(tx, ctx.seller.id, id);
    if (nextListingStatus(row.status, "unpublish", { by: "SELLER", unpublishedBy: row.unpublishedBy }) === null) throw new MarketRuleError("listing_not_live", "Only a live listing can be unpublished.", 409);
    const moved = await tx.marketListing.updateMany({ where: { id, sellerId: ctx.seller.id, status: "APPROVED" }, data: { status: "UNPUBLISHED", ...unpublishRecord("SELLER", null, new Date()) } });
    if (moved.count !== 1) throw new MarketRuleError("listing_changed", "This listing changed. Reload it and try again.", 409);
    await marketAuditTx(tx, "market.listing.unpublished", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: id, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest },
    });
    return loadScoped(tx, ctx.seller.id, id);
  }, TX);
}

/** Stock and the on/off switch for one option. Neither needs a new review. */
export async function updateVariant(who: Who, listingId: string, variantId: string, patch: { stockQty?: number | null; active?: boolean }): Promise<ListingRow> {
  const { ctx, ip } = who;
  return db.$transaction(async (tx) => {
    await listingLock(tx, listingId);
    const row = await loadScoped(tx, ctx.seller.id, listingId);
    const variant = row.variants.find((v) => v.id === variantId);
    if (!variant) throw new MarketRuleError("variant_not_found", "That option doesn't exist.", 404);
    const fields: string[] = [];
    if (patch.stockQty !== undefined) {
      const problem = stockProblem(row.type as ListingTypeName, patch.stockQty);
      if (problem) throw new MarketRuleError("stock_invalid", problem, 400);
      const ok = await setVariantStock(tx, { sellerId: ctx.seller.id, listingId, variantId }, patch.stockQty);
      if (!ok) throw new MarketRuleError("stock_below_reserved", "Stock can't be lower than what's already reserved for orders (" + variant.reservedQty + ").", 409);
      fields.push("stock");
    }
    if (patch.active !== undefined) {
      await tx.marketListingVariant.updateMany({ where: { id: variantId, listingId }, data: { active: patch.active } });
      fields.push("active");
    }
    await marketAuditTx(tx, "market.listing.updated", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: listingId, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, variantId, fields, fromStatus: row.status, toStatus: row.status, material: [] },
    });
    return loadScoped(tx, ctx.seller.id, listingId);
  }, TX);
}

export const MAX_TERRITORIES_PER_LISTING = 100;

export async function setListingTerritories(who: Who, listingId: string, territoryIds: string[]): Promise<ListingRow> {
  const { ctx, ip } = who;
  const ids = [...new Set(territoryIds)];
  if (ids.length > MAX_TERRITORIES_PER_LISTING) throw new MarketRuleError("too_many_territories", "Pick up to " + MAX_TERRITORIES_PER_LISTING + " places.", 400);
  return db.$transaction(async (tx) => {
    await listingLock(tx, listingId);
    const row = await loadScoped(tx, ctx.seller.id, listingId);
    if (row.type !== "SERVICE") throw new MarketRuleError("not_a_service", "Only services have a service area.", 400);
    if (row.status === "PENDING_REVIEW") throw new MarketRuleError("listing_in_review", "This listing is waiting for review. You can change it once we've decided.", 409);
    if (isTakenDown(row)) throw takenDown();
    if (ids.length === 0 && row.status !== "DRAFT" && row.status !== "REJECTED" && row.status !== "UNPUBLISHED") {
      throw new MarketRuleError("territory_required", "A live service needs at least one place. Unpublish it first to clear them all.", 409);
    }
    const found = await tx.territory.findMany({ where: { id: { in: ids }, status: { not: "INACTIVE" }, scope: { in: ["ZIP", "CITY", "COUNTY", "STATE"] } }, select: { id: true, state: true } });
    if (found.length !== ids.length) throw new MarketRuleError("territory_invalid", "One of those places isn't available.", 400);
    // Places can change without a new review, so a live listing can't be moved into a state the seller has no license for.
    const had = new Set(row.territories.map((t) => t.territoryId));
    const added = found.filter((t) => !had.has(t.id));
    if (row.status === "APPROVED" && added.length > 0) {
      const category = await tx.marketCategory.findUniqueOrThrow({ where: { id: row.categoryId }, select: { requiresCredential: true, parent: { select: { requiresCredential: true } } } });
      const gap = await credentialGap(tx, ctx.seller, category, added.map((t) => t.state));
      if (gap.missing.includes("LICENSE")) throw new MarketRuleError("credential_missing", missingCredentialMessage(["LICENSE"], gap.detail), 409);
    }
    await tx.marketListingTerritory.deleteMany({ where: { listingId, territoryId: { notIn: ids } } });
    if (ids.length > 0) await tx.marketListingTerritory.createMany({ data: ids.map((territoryId) => ({ listingId, territoryId })), skipDuplicates: true });
    const status = statusAfterEdit(row.status, [], row.unpublishedBy);
    if (status !== null && status !== row.status) await tx.marketListing.updateMany({ where: { id: listingId, sellerId: ctx.seller.id, status: row.status }, data: { status } });
    await marketAuditTx(tx, "market.listing.updated", {
      actor: { id: ctx.userId, email: ctx.email }, resource: "MarketListing", resourceId: listingId, ip,
      metadata: { sellerId: ctx.seller.id, isTest: ctx.seller.isTest, fields: ["service_area"], territoryCount: ids.length, fromStatus: row.status, toStatus: status ?? row.status, material: [] },
    });
    return loadScoped(tx, ctx.seller.id, listingId);
  }, TX);
}

export type ListingSummary = Pick<MarketListing, "id" | "title" | "type" | "status" | "priceCents" | "rejectionReason" | "updatedAt"> & { category: { name: string } };

export async function listSellerListings(sellerId: string): Promise<ListingSummary[]> {
  return db.marketListing.findMany({
    where: { sellerId },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: MAX_LISTINGS_PER_SELLER,
    select: { id: true, title: true, type: true, status: true, priceCents: true, rejectionReason: true, updatedAt: true, category: { select: { name: true } } },
  });
}

/** What a seller may see of a listing: everything except who reviewed it. */
export function listingView(row: ListingRow) {
  const { reviewedBy: _reviewedBy, ...rest } = row;
  void _reviewedBy;
  return rest;
}
export type ListingView = ReturnType<typeof listingView>;
