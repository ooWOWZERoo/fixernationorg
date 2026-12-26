// Reviewing listings: the admin list, approve, reject, force-unpublish and reinstate.
// Every change takes the same per-listing lock the seller's own changes take, checks
// the seller and the go-live gate again inside the transaction, and writes its audit
// row in that transaction. The seller hears about it after the change is saved. An admin who
// owns the shop or works for it can do none of it.
import { Prisma, type ListingStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { sendTransactionalEmail } from "@/lib/email";
import { buildListingDecisionEmail, listingDecisionCopy, type ListingDecision } from "@/lib/emails/market-listing-decision";
import { createNotification } from "@/lib/notifications";
import { siteOrigin } from "@/lib/site-origin";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { depositMessage } from "./listing-gate";
import { CLEARED_UNPUBLISH, nextListingStatus, unpublishRecord } from "./listing-rules";
import { matchListing, ruleAuditMetadata, type RuleHit } from "./prohibited-match";
import { maskText } from "./scrub";
import { LISTING_INCLUDE, listingLock, listingReadiness, type ListingRow } from "./seller-listings";
import { auditRefusals, refuseOwnShop } from "./party";
import { reasonProblem, type ModerationStatus } from "./moderation-rules";

const TX = { timeout: 20_000, maxWait: 10_000 };
const PAGE_SIZE = 25;

const REVIEW_INCLUDE = {
  ...LISTING_INCLUDE,
  seller: { select: { id: true, displayName: true, slug: true, status: true, isTest: true, ownerUserId: true } },
} satisfies Prisma.MarketListingInclude;
type ReviewRow = Prisma.MarketListingGetPayload<{ include: typeof REVIEW_INCLUDE }>;

const notFound = () => new MarketRuleError("listing_not_found", "That listing doesn't exist.", 404);
const changed = () => new MarketRuleError("listing_changed", "Someone changed this listing just now. Reload it and try again.", 409);
const sellerNotActive = () =>
  new MarketRuleError("seller_not_active", "This seller isn't active right now, so their listings can't be decided. Reinstate the seller first.", 409);

async function loadForReview(tx: Prisma.TransactionClient, id: string): Promise<ReviewRow> {
  const row = await tx.marketListing.findUnique({ where: { id }, include: REVIEW_INCLUDE });
  if (!row) throw notFound();
  return row;
}

export interface QueueQuery {
  status: ModerationStatus;
  q?: string;
  page: number;
}

const QUEUE_SELECT = {
  id: true, title: true, type: true, status: true, priceCents: true, updatedAt: true, unpublishedBy: true,
  category: { select: { name: true } },
  seller: { select: { id: true, displayName: true, status: true, isTest: true } },
  _count: { select: { media: true } },
} satisfies Prisma.MarketListingSelect;

export interface DepositAttention {
  listingId: string;
  title: string;
  sellerName: string;
  priceCents: number;
  problem: string;
}

/** Live services nobody can book, because the deposit or what's left after it can't be charged. Listed only: nothing is hidden or canceled. */
export async function listDepositAttention(batch = 500): Promise<DepositAttention[]> {
  const out: DepositAttention[] = [];
  for (let after: string | null = null; ; ) {
    const rows: { id: string; title: string; priceCents: number; serviceDetail: { depositBps: number } | null; seller: { displayName: string } }[] = await db.marketListing.findMany({
      where: { type: "SERVICE", status: "APPROVED", ...(after === null ? {} : { id: { gt: after } }) }, orderBy: { id: "asc" }, take: batch,
      select: { id: true, title: true, priceCents: true, serviceDetail: { select: { depositBps: true } }, seller: { select: { displayName: true } } },
    });
    for (const l of rows) {
      const problem = depositMessage(l.priceCents, l.serviceDetail?.depositBps ?? null);
      if (problem) out.push({ listingId: l.id, title: l.title, sellerName: l.seller.displayName, priceCents: l.priceCents, problem });
    }
    if (rows.length < batch) return out;
    after = rows[rows.length - 1].id;
  }
}

/** Oldest first for the review queue, so nobody waits behind newer listings. Newest first for the rest. */
export async function listForModeration(query: QueueQuery) {
  const q = query.q?.trim();
  const contains = q ? { contains: q, mode: "insensitive" as const } : null;
  const where: Prisma.MarketListingWhereInput = {
    status: query.status,
    ...(contains ? { OR: [{ title: contains }, { seller: { displayName: contains } }] } : {}),
  };
  const [total, listings, counts] = await Promise.all([
    db.marketListing.count({ where }),
    db.marketListing.findMany({
      where,
      orderBy: [{ updatedAt: query.status === "PENDING_REVIEW" ? "asc" : "desc" }, { id: "asc" }],
      skip: (query.page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: QUEUE_SELECT,
    }),
    db.marketListing.groupBy({ by: ["status"], where: { status: { in: ["PENDING_REVIEW", "APPROVED", "UNPUBLISHED", "REJECTED"] } }, _count: { _all: true } }),
  ]);
  const byStatus: Record<string, number> = {};
  for (const c of counts) byStatus[c.status] = c._count._all;
  return { listings, total, page: query.page, pageSize: PAGE_SIZE, counts: byStatus };
}

export interface ReviewView {
  listing: ReviewRow;
  /** What would stop this listing going live now, in the seller's words. */
  problems: string[];
  /** Prohibited-items rules the text matches. Advice only: they never stop a decision. */
  ruleHits: RuleHit[];
}

export async function getForReview(id: string): Promise<ReviewView | null> {
  const listing = await db.marketListing.findUnique({ where: { id }, include: REVIEW_INCLUDE });
  if (!listing) return null;
  return { listing, problems: await listingReadiness(listing.sellerId, listing), ruleHits: matchListing(listing) };
}

export type DecisionResult = { ok: true; listing: ReviewRow } | { ok: false; problems: string[] };

type Move = { id: string; status: ListingStatus };
const admin = { by: "ADMIN" as const };

/** Sends the seller their notification and email. A failure here never undoes the decision. */
async function tellSeller(row: ReviewRow, kind: ListingDecision, reason: string | null): Promise<void> {
  const copy = listingDecisionCopy(kind, row.title, reason);
  const url = siteOrigin() + "/account/seller/listings/" + encodeURIComponent(row.id) + "?sellerId=" + encodeURIComponent(row.sellerId);
  await createNotification(row.seller.ownerUserId, "MARKET_LISTING_" + kind.toUpperCase(), copy.notificationTitle, copy.paragraphs[0], "/account/seller/listings/" + encodeURIComponent(row.id) + "?sellerId=" + encodeURIComponent(row.sellerId));
  try {
    const owner = await db.user.findUnique({ where: { id: row.seller.ownerUserId }, select: { email: true } });
    if (owner) await sendTransactionalEmail({ to: owner.email, ...buildListingDecisionEmail({ kind, title: row.title, reason, url }) });
  } catch (err) {
    console.error("[market] listing decision email failed:", errorKind(err));
  }
}

function audit(tx: Prisma.TransactionClient, by: AuditBy, action: string, row: ReviewRow, metadata: Record<string, unknown>) {
  return marketAuditTx(tx, action, {
    ...by, resource: "MarketListing", resourceId: row.id,
    metadata: { sellerId: row.sellerId, isTest: row.seller.isTest, type: row.type, fromStatus: row.status, ...ruleAuditMetadata(row), ...metadata },
  });
}

/** Moves the listing only if it is still where we read it, so a decision made a moment ago is never overwritten. */
async function move(tx: Prisma.TransactionClient, from: Move, data: Prisma.MarketListingUpdateManyMutationInput): Promise<void> {
  const moved = await tx.marketListing.updateMany({ where: { id: from.id, status: from.status }, data });
  if (moved.count !== 1) throw changed();
}

export async function approveListing(by: AuditBy, adminId: string, id: string): Promise<DecisionResult> {
  const result = await auditRefusals(by, () => db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadForReview(tx, id);
    await refuseOwnShop(tx, by, row.sellerId, "listing_approve");
    if (nextListingStatus(row.status, "approve", { ...admin, unpublishedBy: row.unpublishedBy }) === null) {
      throw new MarketRuleError("listing_not_pending", "Only a listing that's waiting for review can be approved.", 409);
    }
    if (row.seller.status !== "ACTIVE") throw sellerNotActive();
    const problems = await listingReadiness(row.sellerId, row, tx);
    if (problems.length > 0) return { ok: false as const, problems };
    const now = new Date();
    await move(tx, row, { status: "APPROVED", reviewedBy: adminId, reviewedAt: now, rejectionReason: null, publishedAt: row.publishedAt ?? now, ...CLEARED_UNPUBLISH });
    await audit(tx, by, "market.listing.approved", row, { toStatus: "APPROVED" });
    return { ok: true as const, row, listing: await loadForReview(tx, id) };
  }, TX));
  if (!result.ok) return result;
  await tellSeller(result.row, "approved", null);
  return { ok: true, listing: result.listing };
}

export async function rejectListing(by: AuditBy, adminId: string, id: string, reason: string): Promise<DecisionResult> {
  const problem = reasonProblem(reason, "a reason");
  if (problem) throw new MarketRuleError("reason_invalid", problem, 400);
  const text = reason.trim();
  const result = await auditRefusals(by, () => db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadForReview(tx, id);
    await refuseOwnShop(tx, by, row.sellerId, "listing_reject");
    if (nextListingStatus(row.status, "reject", { ...admin, unpublishedBy: row.unpublishedBy }) === null) {
      throw new MarketRuleError("listing_not_pending", "Only a listing that's waiting for review can be sent back.", 409);
    }
    if (row.seller.status !== "ACTIVE") throw sellerNotActive();
    await move(tx, row, { status: "REJECTED", reviewedBy: adminId, reviewedAt: new Date(), rejectionReason: text });
    await audit(tx, by, "market.listing.rejected", row, { toStatus: "REJECTED", reason: maskText(text) });
    return { row, listing: await loadForReview(tx, id) };
  }, TX));
  await tellSeller(result.row, "rejected", text);
  return { ok: true, listing: result.listing };
}

/** Takes a live listing off the shop. The seller can't put it back; only reinstateListing can. */
export async function forceUnpublish(by: AuditBy, id: string, reason: string): Promise<DecisionResult> {
  const problem = reasonProblem(reason, "a reason");
  if (problem) throw new MarketRuleError("reason_invalid", problem, 400);
  const text = reason.trim();
  const result = await auditRefusals(by, () => db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadForReview(tx, id);
    await refuseOwnShop(tx, by, row.sellerId, "listing_unpublish");
    if (nextListingStatus(row.status, "unpublish", { ...admin, unpublishedBy: row.unpublishedBy }) === null) {
      throw new MarketRuleError("listing_not_live", "Only a live listing can be taken off the shop.", 409);
    }
    await move(tx, row, { status: "UNPUBLISHED", ...unpublishRecord("ADMIN", text, new Date()) });
    await audit(tx, by, "market.listing.unpublished", row, { toStatus: "UNPUBLISHED", by: "ADMIN", reason: maskText(text) });
    return { row, listing: await loadForReview(tx, id) };
  }, TX));
  await tellSeller(result.row, "unpublished", text);
  return { ok: true, listing: result.listing };
}

/** Puts an unpublished listing back on the shop, as long as it could be approved today. */
export async function reinstateListing(by: AuditBy, id: string): Promise<DecisionResult> {
  const result = await auditRefusals(by, () => db.$transaction(async (tx) => {
    await listingLock(tx, id);
    const row = await loadForReview(tx, id);
    await refuseOwnShop(tx, by, row.sellerId, "listing_reinstate");
    if (nextListingStatus(row.status, "republish", { ...admin, unpublishedBy: row.unpublishedBy }) === null) {
      throw new MarketRuleError("listing_not_unpublished", "Only an unpublished listing can be put back.", 409);
    }
    if (row.seller.status !== "ACTIVE") throw sellerNotActive();
    const problems = await listingReadiness(row.sellerId, row, tx);
    if (problems.length > 0) return { ok: false as const, problems };
    await move(tx, row, { status: "APPROVED", ...CLEARED_UNPUBLISH });
    await audit(tx, by, "market.listing.reinstated", row, { toStatus: "APPROVED", takenDownBy: row.unpublishedBy ?? "SELLER" });
    return { ok: true as const, row, listing: await loadForReview(tx, id) };
  }, TX));
  if (!result.ok) return result;
  await tellSeller(result.row, "reinstated", null);
  return { ok: true, listing: result.listing };
}
