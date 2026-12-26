// Verified-purchase reviews. A buyer writes one for a line they bought, once it was delivered or done. The shop can reply
// or report it, and only an admin can hide it, for one of six reasons that never include the rating (review-core.ts).
// Everything is decided here, on the server, from the order line.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import { marketEnv } from "./flags";
import { listingSearchWhere } from "./listing-search-core";
import { notifyAdmins } from "./order-notify";
import { LINE_SELECT, factsOf, reviewsOn, type ReviewPolicy } from "./review-base";
import {
  ADMIN_REVIEWS_PATH, BUYER_REVIEWS_PATH, CODE_BUYER_TEXT, CODE_LABEL, PAGE_SIZE, REVIEW_LIMIT, SELLER_REVIEWS_PATH,
  authorLabel, canEdit, checkEligibility, parseReply, parseReviewEdit, parseReviewInput, parseSellerReport, publicWhere, rejectionByStar, reviewRateKey, summarize,
  type ModerationInput, type ReviewCode, type ReviewStatus, type ReviewSummary, type StarRate,
} from "./review-core";
import { isSellerSelf, ownSellerIds } from "./seller-access";

const TX = { timeout: 20_000, maxWait: 10_000 };
const RESOURCE = "MarketReview";
const off = () => new MarketRuleError("reviews_off", "Reviews aren't open yet.", 404);
const gone = () => new MarketRuleError("review_not_found", "That review isn't available.", 404);

export interface Writer {
  id: string;
  email: string | null;
}

const isUnique = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// ---- Writing a review -------------------------------------------------------------------------

/**
 * Saves a buyer's review of one order line. The line, who bought it and where it stands decide everything: nothing
 * about "verified" comes from the request. A review is held for a check or published at once, as the policy says.
 */
export async function submitReview(who: Writer, lineId: string, raw: unknown, opts: { ip: string | null; now?: Date }): Promise<{ id: string; status: ReviewStatus }> {
  const policy = await reviewsOn();
  if (!policy) throw off();
  const parsed = parseReviewInput(raw);
  if (!parsed.ok) throw new MarketRuleError("review_invalid", parsed.message, 400);
  const now = opts.now ?? new Date();
  const line = await db.marketOrderLine.findFirst({ where: { id: lineId, subOrder: { order: { buyerId: who.id } } }, select: LINE_SELECT });
  if (!line) throw new MarketRuleError("review_line_not_found", "That order isn't available.", 404);
  if (await isSellerSelf(who.id, line.subOrder.sellerId)) {
    await marketAuditTx(db, "market.review.blocked_self", {
      actor: { id: who.id, email: who.email }, ip: opts.ip, resource: RESOURCE, resourceId: line.id, metadata: { orderLineId: line.id, sellerId: line.subOrder.sellerId },
    });
    throw new MarketRuleError("review_own_shop", "You own or work for this shop, so you can't review what it sold.", 403);
  }
  const windowDays = line.reviewRequest?.windowDays ?? policy.windowDays;
  const fit = checkEligibility(factsOf(line), windowDays, now);
  if (!fit.ok) throw new MarketRuleError("review_not_open", fit.message, 409);
  if (line.review) throw new MarketRuleError("review_exists", "You've already reviewed this. You can change it once from your reviews page.", 409);
  const rl = await checkRateLimit(reviewRateKey(who.id), REVIEW_LIMIT.max, REVIEW_LIMIT.windowMs);
  if (!rl.allowed) throw new MarketRuleError("review_rate_limited", "You've written a lot of reviews today. Try again tomorrow.", 429);
  const author = await db.user.findUnique({ where: { id: who.id }, select: { name: true } });
  const status: ReviewStatus = policy.premoderate ? "PENDING" : "PUBLISHED";
  try {
    return await db.$transaction(async (tx) => {
      const row = await tx.marketReview.create({
        data: {
          orderLineId: line.id, listingId: line.listingId, sellerId: line.subOrder.sellerId, authorUserId: who.id, authorLabel: authorLabel(author?.name),
          rating: parsed.value.rating, title: parsed.value.title, body: parsed.value.body, status, simulated: line.subOrder.order.simulated, windowDays, premoderated: policy.premoderate,
        },
        select: { id: true },
      });
      await marketAuditTx(tx, "market.review.submitted", {
        actor: { id: who.id, email: who.email }, ip: opts.ip, resource: RESOURCE, resourceId: row.id, metadata: { orderLineId: line.id, listingId: line.listingId, sellerId: line.subOrder.sellerId, status },
      });
      return { id: row.id, status };
    }, TX);
  } catch (err) {
    if (isUnique(err)) throw new MarketRuleError("review_exists", "You've already reviewed this. You can change it once from your reviews page.", 409);
    throw err;
  }
}

/** One change within the edit window. A review that was checked is checked again, so it leaves the page until it is. */
export async function editReview(who: Writer, reviewId: string, raw: unknown, opts: { ip: string | null; now?: Date }): Promise<{ status: ReviewStatus }> {
  const policy = await reviewsOn();
  if (!policy) throw off();
  const parsed = parseReviewEdit(raw);
  if (!parsed.ok) throw new MarketRuleError("review_invalid", parsed.message, 400);
  const now = opts.now ?? new Date();
  const r = await db.marketReview.findFirst({ where: { id: reviewId, authorUserId: who.id }, select: { id: true, status: true, editedAt: true, createdAt: true } });
  if (!r) throw gone();
  const ok = canEdit(r, policy.editWindowDays, now);
  if (!ok.ok) throw new MarketRuleError("review_not_editable", ok.message, 409);
  const status: ReviewStatus = policy.premoderate ? "PENDING" : "PUBLISHED";
  return db.$transaction(async (tx) => {
    const { count } = await tx.marketReview.updateMany({
      where: { id: r.id, authorUserId: who.id, editedAt: null, status: { in: ["PENDING", "PUBLISHED", "REJECTED"] } },
      data: { rating: parsed.value.rating, title: parsed.value.title, body: parsed.value.body, editedAt: now, status, premoderated: policy.premoderate, moderationCode: null, moderationNote: null, moderatedBy: null, moderatedAt: null },
    });
    if (count === 0) throw new MarketRuleError("review_not_editable", "This review changed while you were editing it. Reload and try again.", 409);
    await marketAuditTx(tx, "market.review.edited", { actor: { id: who.id, email: who.email }, ip: opts.ip, resource: RESOURCE, resourceId: r.id, metadata: { from: r.status, to: status } });
    return { status };
  }, TX);
}

// ---- What the buyer sees ------------------------------------------------------------------------

export interface ToReview {
  lineId: string;
  title: string;
  shop: string;
  service: boolean;
  closesAt: string;
}

export interface MyReview {
  id: string;
  lineId: string;
  rating: number;
  title: string | null;
  body: string;
  status: ReviewStatus;
  /** Why it was turned down or taken down. Never says anything about the rating. */
  reason: string | null;
  listing: string;
  shop: string;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  editUntil: string | null;
  reply: string | null;
  simulated: boolean;
}

const LOOK_AT = 200;

/** Lines this buyer can still review, and the reviews they've written. Null while reviews are off. */
export async function loadBuyerReviews(userId: string, now: Date = new Date()): Promise<{ policy: ReviewPolicy; toReview: ToReview[]; mine: MyReview[] } | null> {
  const policy = await reviewsOn();
  if (!policy) return null;
  const since = new Date(now.getTime() - policy.windowDays * 86_400_000);
  const lines = await db.marketOrderLine.findMany({
    where: {
      review: null,
      AND: [
        { subOrder: { order: { buyerId: userId, paidAt: { not: null } } } },
        {
          OR: [
            { type: { not: "SERVICE" }, subOrder: { status: { in: ["DELIVERED", "COMPLETED", "REFUNDED"] }, deliveredAt: { gte: since } } },
            { type: "SERVICE", booking: { status: "COMPLETED", OR: [{ completedAt: { gte: since } }, { completedAt: null, endAt: { gte: since } }] } },
          ],
        },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LOOK_AT,
    select: LINE_SELECT,
  });
  const own = await ownSellerIds(userId, [...new Set(lines.map((l) => l.subOrder.sellerId))]);
  const toReview: ToReview[] = [];
  for (const l of lines) {
    if (own.has(l.subOrder.sellerId)) continue;
    const fit = checkEligibility(factsOf(l), l.reviewRequest?.windowDays ?? policy.windowDays, now);
    if (fit.ok) toReview.push({ lineId: l.id, title: l.titleSnapshot, shop: l.subOrder.seller.displayName, service: l.type === "SERVICE", closesAt: fit.closesAt.toISOString() });
  }
  const rows = await db.marketReview.findMany({
    where: { authorUserId: userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: LOOK_AT,
    select: {
      id: true, orderLineId: true, rating: true, title: true, body: true, status: true, moderationCode: true, createdAt: true, editedAt: true, simulated: true,
      listing: { select: { title: true } }, seller: { select: { displayName: true } }, reply: { select: { body: true, status: true } },
    },
  });
  const mine = rows.map((r): MyReview => {
    const edit = canEdit(r, policy.editWindowDays, now);
    return {
      id: r.id, lineId: r.orderLineId, rating: r.rating, title: r.title, body: r.body, status: r.status,
      reason: (r.status === "REJECTED" || r.status === "REMOVED") && r.moderationCode ? CODE_BUYER_TEXT[r.moderationCode] : null,
      listing: r.listing.title, shop: r.seller.displayName, createdAt: r.createdAt.toISOString(), editedAt: r.editedAt?.toISOString() ?? null,
      canEdit: edit.ok, editUntil: edit.ok ? new Date(r.createdAt.getTime() + policy.editWindowDays * 86_400_000).toISOString() : null,
      reply: r.reply?.status === "PUBLISHED" ? r.reply.body : null, simulated: r.simulated,
    };
  });
  return { policy, toReview, mine };
}

// ---- What the public sees --------------------------------------------------------------------------

export interface PublicReview {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  author: string;
  createdAt: string;
  edited: boolean;
  /** Set on a seller's page, where reviews of different listings are mixed. */
  listing: { title: string; slug: string } | null;
  reply: { body: string; createdAt: string } | null;
}

export interface ReviewPage {
  summary: ReviewSummary;
  reviews: PublicReview[];
  page: number;
  pages: number;
}

const visible = () => publicWhere({ vercelEnv: marketEnv().vercelEnv });

/** Published reviews only, newest first, and nothing from a simulated order unless this is the Preview site. The rating never decides what shows or in what order. */
async function readPage(scope: { listingId: string } | { sellerId: string }, page: number): Promise<ReviewPage> {
  const where = { ...scope, ...visible() };
  const [groups, rows] = await Promise.all([
    db.marketReview.groupBy({ by: ["rating"], where, _count: { _all: true } }),
    db.marketReview.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
      select: { id: true, rating: true, title: true, body: true, authorLabel: true, createdAt: true, editedAt: true, listing: { select: { title: true, slug: true } }, reply: { select: { body: true, status: true, createdAt: true } } },
    }),
  ]);
  const summary = summarize(Object.fromEntries(groups.map((g) => [g.rating, g._count._all])));
  return {
    summary, page, pages: Math.max(1, Math.ceil(summary.count / PAGE_SIZE)),
    reviews: rows.map((r) => ({
      id: r.id, rating: r.rating, title: r.title, body: r.body, author: r.authorLabel, createdAt: r.createdAt.toISOString(), edited: r.editedAt !== null,
      listing: "sellerId" in scope ? r.listing : null,
      reply: r.reply?.status === "PUBLISHED" ? { body: r.reply.body, createdAt: r.reply.createdAt.toISOString() } : null,
    })),
  };
}

/** Null while reviews are off or the listing isn't one the public can see. */
export async function loadListingReviews(slug: string, includeTestSellers: boolean, page = 1): Promise<ReviewPage | null> {
  if (!(await reviewsOn())) return null;
  const listing = await db.marketListing.findFirst({ where: { ...listingSearchWhere({ includeTestSellers }), slug }, select: { id: true } });
  return listing ? readPage({ listingId: listing.id }, page) : null;
}

/** The same for everything a seller has sold. */
export async function loadSellerReviews(slug: string, includeTestSellers: boolean, page = 1): Promise<ReviewPage | null> {
  if (!(await reviewsOn())) return null;
  const seller = await db.seller.findFirst({ where: { slug, status: "ACTIVE", ...(includeTestSellers ? {} : { isTest: false }) }, select: { id: true } });
  return seller ? readPage({ sellerId: seller.id }, page) : null;
}

// ---- The shop's side -----------------------------------------------------------------------------------

export interface SellerReviewRow {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  author: string;
  listing: string;
  createdAt: string;
  reply: { body: string; status: ReviewStatus; reason: string | null } | null;
  reported: boolean;
}

/** Reviews of this shop that are showing, newest first, with its reply and whether it has reported them. */
export async function loadShopReviews(sellerId: string, page: number): Promise<{ policy: ReviewPolicy; rows: SellerReviewRow[]; page: number; pages: number } | null> {
  const policy = await reviewsOn();
  if (!policy) return null;
  const where = { sellerId, ...visible() };
  const [total, rows] = await Promise.all([
    db.marketReview.count({ where }),
    db.marketReview.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
      select: {
        id: true, rating: true, title: true, body: true, authorLabel: true, createdAt: true, listing: { select: { title: true } },
        reply: { select: { body: true, status: true, moderationCode: true } }, reports: { where: { sellerId }, select: { id: true } },
      },
    }),
  ]);
  return {
    policy, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    rows: rows.map((r) => ({
      id: r.id, rating: r.rating, title: r.title, body: r.body, author: r.authorLabel, listing: r.listing.title, createdAt: r.createdAt.toISOString(),
      reply: r.reply ? { body: r.reply.body, status: r.reply.status, reason: (r.reply.status === "REJECTED" || r.reply.status === "REMOVED") && r.reply.moderationCode ? CODE_BUYER_TEXT[r.reply.moderationCode] : null } : null,
      reported: r.reports.length > 0,
    })),
  };
}

export interface ShopActor {
  userId: string;
  email: string | null;
  sellerId: string;
  ip: string | null;
}

/** A published review of this shop, or a 404. The reviews of other shops don't exist as far as this shop can tell. */
async function ownReview(sellerId: string, reviewId: string) {
  const r = await db.marketReview.findFirst({ where: { id: reviewId, sellerId, status: "PUBLISHED" }, select: { id: true, listing: { select: { title: true } } } });
  if (!r) throw gone();
  return r;
}

/** One reply per review. It's checked first when reviews are, and the shop can't change or delete it. */
export async function replyToReview(who: ShopActor, reviewId: string, raw: unknown): Promise<{ status: ReviewStatus }> {
  const policy = await reviewsOn();
  if (!policy) throw off();
  if (!policy.sellerReply) throw new MarketRuleError("replies_off", "Replies to reviews aren't open yet.", 404);
  const parsed = parseReply(raw);
  if (!parsed.ok) throw new MarketRuleError("reply_invalid", parsed.message, 400);
  const r = await ownReview(who.sellerId, reviewId);
  const status: ReviewStatus = policy.premoderate ? "PENDING" : "PUBLISHED";
  try {
    await db.$transaction(async (tx) => {
      const reply = await tx.marketReviewReply.create({ data: { reviewId: r.id, sellerId: who.sellerId, authorUserId: who.userId, body: parsed.value.body, status }, select: { id: true } });
      await marketAuditTx(tx, "market.review.reply_submitted", { actor: { id: who.userId, email: who.email }, ip: who.ip, resource: "MarketReviewReply", resourceId: reply.id, metadata: { reviewId: r.id, sellerId: who.sellerId, status } });
    }, TX);
  } catch (err) {
    if (isUnique(err)) throw new MarketRuleError("reply_exists", "This review already has a reply from your shop.", 409);
    throw err;
  }
  return { status };
}

/** Tells our team a review breaks a rule. The shop can't hide or delete it: an admin decides. */
export async function reportReview(who: ShopActor, reviewId: string, raw: unknown): Promise<void> {
  if (!(await reviewsOn())) throw off();
  const parsed = parseSellerReport(raw);
  if (!parsed.ok) throw new MarketRuleError("report_invalid", parsed.message, 400);
  const r = await ownReview(who.sellerId, reviewId);
  try {
    await db.$transaction(async (tx) => {
      const report = await tx.marketReviewReport.create({ data: { reviewId: r.id, sellerId: who.sellerId, reportedBy: who.userId, reason: parsed.value.reason, note: parsed.value.note }, select: { id: true } });
      await marketAuditTx(tx, "market.review.reported", { actor: { id: who.userId, email: who.email }, ip: who.ip, resource: "MarketReviewReport", resourceId: report.id, metadata: { reviewId: r.id, sellerId: who.sellerId, reason: parsed.value.reason } });
      await notifyAdmins(tx, { type: "MARKET_REVIEW_REPORTED", title: "A shop reported a review", body: "A shop says a review of " + r.listing.title + " breaks the review rules. It's in the review queue.", link: ADMIN_REVIEWS_PATH });
    }, TX);
  } catch (err) {
    if (isUnique(err)) throw new MarketRuleError("report_exists", "You've already reported this review. Our team will look at it.", 409);
    throw err;
  }
}

// ---- The admin's queue ---------------------------------------------------------------------------------------

/**
 * What an admin looks at. There is no rating anywhere in it, and no way to ask for one: a person checking for personal
 * information or abuse shouldn't be nudged by the stars. Oldest first, always.
 */
export interface QueueItem {
  kind: "review" | "reply" | "report";
  id: string;
  title: string | null;
  body: string;
  author: string;
  listing: string;
  seller: { id: string; displayName: string };
  createdAt: string;
  simulated: boolean;
  edited: boolean;
  /** For a report: what the shop said was wrong, and its note. */
  reportReason: string | null;
  reportNote: string | null;
  /** The admin owns or works for this shop, or wrote this review, so another admin has to decide. */
  blocked: boolean;
  /** For a review: when it last changed. Sent back with approve or turn down, so text the admin hasn't read can't be decided on. */
  version: string | null;
}

export async function loadAdminQueue(adminId: string): Promise<{ items: QueueItem[]; rates: StarRate[]; policy: ReviewPolicy | null }> {
  const [reviews, replies, reports, rates, policy] = await Promise.all([
    db.marketReview.findMany({
      where: { status: "PENDING" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200,
      select: { id: true, title: true, body: true, authorLabel: true, authorUserId: true, createdAt: true, editedAt: true, updatedAt: true, simulated: true, listing: { select: { title: true } }, seller: { select: { id: true, displayName: true } } },
    }),
    db.marketReviewReply.findMany({
      where: { status: "PENDING" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200,
      select: { id: true, body: true, createdAt: true, seller: { select: { id: true, displayName: true } }, review: { select: { simulated: true, listing: { select: { title: true } } } } },
    }),
    db.marketReviewReport.findMany({
      where: { status: "OPEN" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200,
      select: {
        id: true, reason: true, note: true, createdAt: true, seller: { select: { id: true, displayName: true } },
        review: { select: { title: true, body: true, authorLabel: true, authorUserId: true, editedAt: true, simulated: true, listing: { select: { title: true } }, seller: { select: { id: true, displayName: true } } } },
      },
    }),
    loadRejectionRates(),
    reviewsOn(),
  ]);
  const own = await ownSellerIds(adminId, [...new Set([...reviews.map((r) => r.seller.id), ...replies.map((r) => r.seller.id), ...reports.map((r) => r.review.seller.id), ...reports.map((r) => r.seller.id)])]);
  const items: QueueItem[] = [
    ...reviews.map((r): QueueItem => ({
      kind: "review", id: r.id, title: r.title, body: r.body, author: r.authorLabel, listing: r.listing.title, seller: r.seller, createdAt: r.createdAt.toISOString(), simulated: r.simulated, edited: r.editedAt !== null,
      reportReason: null, reportNote: null, blocked: own.has(r.seller.id) || r.authorUserId === adminId, version: r.updatedAt.toISOString(),
    })),
    ...replies.map((r): QueueItem => ({
      kind: "reply", id: r.id, title: null, body: r.body, author: r.seller.displayName, listing: r.review.listing.title, seller: r.seller, createdAt: r.createdAt.toISOString(), simulated: r.review.simulated, edited: false,
      reportReason: null, reportNote: null, blocked: own.has(r.seller.id), version: null,
    })),
    ...reports.map((r): QueueItem => ({
      kind: "report", id: r.id, title: r.review.title, body: r.review.body, author: r.review.authorLabel, listing: r.review.listing.title, seller: r.review.seller, createdAt: r.createdAt.toISOString(), simulated: r.review.simulated, edited: r.review.editedAt !== null,
      reportReason: CODE_LABEL[r.reason], reportNote: r.note, blocked: own.has(r.review.seller.id) || own.has(r.seller.id) || r.review.authorUserId === adminId, version: null,
    })),
  ];
  // By when it arrived, nothing else.
  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { items, rates, policy };
}

/** How often each star rating was turned down, over every review an admin has decided on. */
export async function loadRejectionRates(): Promise<StarRate[]> {
  const rows = await db.marketReview.groupBy({
    by: ["rating", "status"], where: { moderatedAt: { not: null }, status: { in: ["PUBLISHED", "REJECTED", "REMOVED"] } }, _count: { _all: true },
  });
  return rejectionByStar(rows.map((r) => ({ rating: r.rating, status: r.status, count: r._count._all })));
}

/** For the sidebar: reviews, replies and reports waiting. */
export async function reviewsNeedingAdmin(): Promise<number> {
  const [a, b, c] = await Promise.all([db.marketReview.count({ where: { status: "PENDING" } }), db.marketReviewReply.count({ where: { status: "PENDING" } }), db.marketReviewReport.count({ where: { status: "OPEN" } })]);
  return a + b + c;
}

type Tx = Prisma.TransactionClient;
const changed = () => new MarketRuleError("review_changed", "Someone else already decided this, or it changed. Reload the page.", 409);
const ownShop = () => new MarketRuleError("review_own_shop", "This is about a shop you own or work for, or a review you wrote. Ask another admin to decide.", 403);
const editedSince = () => new MarketRuleError("review_changed", "The writer changed this review after you opened the page. The new text is showing now. Read it again, then decide.", 409);
const REASON_NOTE = (code: ReviewCode) => " " + CODE_BUYER_TEXT[code];

async function takeDown(tx: Tx, by: AuditBy, adminId: string, reviewId: string, code: ReviewCode, note: string | null, now: Date, how: "removed" | "actioned"): Promise<{ authorUserId: string | null; title: string }> {
  const { count } = await tx.marketReview.updateMany({ where: { id: reviewId, status: "PUBLISHED" }, data: { status: "REMOVED", moderationCode: code, moderationNote: note, moderatedBy: adminId, moderatedAt: now } });
  if (count === 0) throw changed();
  const r = await tx.marketReview.findUniqueOrThrow({ where: { id: reviewId }, select: { authorUserId: true, listing: { select: { title: true } } } });
  await tx.marketReviewReport.updateMany({ where: { reviewId, status: "OPEN" }, data: { status: "ACTIONED", resolvedBy: adminId, resolvedAt: now, resolution: "Taken down. " + CODE_LABEL[code] } });
  await marketAuditTx(tx, "market.review.removed", { ...by, resource: RESOURCE, resourceId: reviewId, metadata: { code, via: how } });
  return { authorUserId: r.authorUserId, title: r.listing.title };
}

/**
 * An admin's decision on one thing in the queue. Turning a review or reply down, or taking it down, needs one of the six
 * reasons. Nothing here reads the rating. An admin can't decide about their own shop or their own review.
 */
export async function moderate(by: AuditBy, adminId: string, id: string, input: ModerationInput): Promise<{ status: string }> {
  const now = new Date();
  if (input.target === "review") {
    const r = await db.marketReview.findUnique({ where: { id }, select: { sellerId: true, authorUserId: true } });
    if (!r) throw gone();
    if ((await isSellerSelf(adminId, r.sellerId)) || r.authorUserId === adminId) throw ownShop();
    return db.$transaction(async (tx) => {
      if (input.action === "remove") {
        const t = await takeDown(tx, by, adminId, id, input.code as ReviewCode, input.note, now, "removed");
        if (t.authorUserId) await tx.notification.create({ data: { userId: t.authorUserId, type: "MARKET_REVIEW_DECIDED", title: "Your review was taken down", body: "We took down your review of " + t.title + "." + REASON_NOTE(input.code as ReviewCode), link: BUYER_REVIEWS_PATH } });
        return { status: "REMOVED" };
      }
      const to = input.action === "approve" ? "PUBLISHED" : "REJECTED";
      // The buyer can edit a waiting review, so the decision only counts for the version the admin read.
      const seen = input.version ? new Date(input.version) : null;
      if (!seen || Number.isNaN(seen.getTime())) throw editedSince();
      const { count } = await tx.marketReview.updateMany({
        where: { id, status: "PENDING", updatedAt: seen },
        data: { status: to, moderationCode: input.code, moderationNote: input.note, moderatedBy: adminId, moderatedAt: now },
      });
      if (count === 0) {
        const now_ = await tx.marketReview.findUnique({ where: { id }, select: { status: true } });
        throw now_?.status === "PENDING" ? editedSince() : changed();
      }
      const full = await tx.marketReview.findUniqueOrThrow({ where: { id }, select: { authorUserId: true, listing: { select: { title: true } } } });
      await marketAuditTx(tx, input.action === "approve" ? "market.review.approved" : "market.review.rejected", { ...by, resource: RESOURCE, resourceId: id, metadata: { code: input.code } });
      if (full.authorUserId) {
        await tx.notification.create({
          data: {
            userId: full.authorUserId, type: "MARKET_REVIEW_DECIDED", link: BUYER_REVIEWS_PATH,
            title: to === "PUBLISHED" ? "Your review is up" : "Your review wasn't published",
            body: to === "PUBLISHED" ? "Your review of " + full.listing.title + " is now showing." : "We didn't publish your review of " + full.listing.title + "." + REASON_NOTE(input.code as ReviewCode),
          },
        });
      }
      return { status: to };
    }, TX);
  }
  if (input.target === "reply") {
    const reply = await db.marketReviewReply.findUnique({ where: { id }, select: { sellerId: true, seller: { select: { ownerUserId: true } } } });
    if (!reply) throw gone();
    if (await isSellerSelf(adminId, reply.sellerId)) throw ownShop();
    return db.$transaction(async (tx) => {
      const to = input.action === "approve" ? "PUBLISHED" : input.action === "reject" ? "REJECTED" : "REMOVED";
      const { count } = await tx.marketReviewReply.updateMany({
        where: { id, status: input.action === "remove" ? "PUBLISHED" : "PENDING" },
        data: { status: to, moderationCode: input.code, moderationNote: input.note, moderatedBy: adminId, moderatedAt: now },
      });
      if (count === 0) throw changed();
      await marketAuditTx(tx, "market.review.reply_" + (to === "PUBLISHED" ? "approved" : to === "REJECTED" ? "rejected" : "removed"), { ...by, resource: "MarketReviewReply", resourceId: id, metadata: { code: input.code } });
      await tx.notification.create({
        data: {
          userId: reply.seller.ownerUserId, type: "MARKET_REVIEW_DECIDED", link: SELLER_REVIEWS_PATH + "?sellerId=" + encodeURIComponent(reply.sellerId),
          title: to === "PUBLISHED" ? "Your reply is up" : "Your reply isn't showing",
          body: to === "PUBLISHED" ? "Your reply to a review is now showing." : "We didn't publish your reply to a review." + REASON_NOTE(input.code as ReviewCode),
        },
      });
      return { status: to };
    }, TX);
  }
  const report = await db.marketReviewReport.findUnique({ where: { id }, select: { reviewId: true, sellerId: true, status: true, review: { select: { sellerId: true, authorUserId: true } }, seller: { select: { ownerUserId: true } } } });
  if (!report) throw gone();
  if ((await isSellerSelf(adminId, report.review.sellerId)) || report.review.authorUserId === adminId) throw ownShop();
  return db.$transaction(async (tx) => {
    const link = SELLER_REVIEWS_PATH + "?sellerId=" + encodeURIComponent(report.sellerId);
    if (input.action === "dismiss") {
      const { count } = await tx.marketReviewReport.updateMany({ where: { id, status: "OPEN" }, data: { status: "DISMISSED", resolvedBy: adminId, resolvedAt: now, resolution: input.note } });
      if (count === 0) throw changed();
      await marketAuditTx(tx, "market.review.report_dismissed", { ...by, resource: "MarketReviewReport", resourceId: id, metadata: { reviewId: report.reviewId } });
      await tx.notification.create({ data: { userId: report.seller.ownerUserId, type: "MARKET_REVIEW_DECIDED", title: "We looked at your report", body: "We looked at the review you reported and it stays up. We can't always say more than that.", link } });
      return { status: "DISMISSED" };
    }
    const t = await takeDown(tx, by, adminId, report.reviewId, input.code as ReviewCode, input.note, now, "actioned");
    await marketAuditTx(tx, "market.review.report_actioned", { ...by, resource: "MarketReviewReport", resourceId: id, metadata: { reviewId: report.reviewId, code: input.code } });
    if (t.authorUserId) await tx.notification.create({ data: { userId: t.authorUserId, type: "MARKET_REVIEW_DECIDED", title: "Your review was taken down", body: "We took down your review of " + t.title + "." + REASON_NOTE(input.code as ReviewCode), link: BUYER_REVIEWS_PATH } });
    await tx.notification.create({ data: { userId: report.seller.ownerUserId, type: "MARKET_REVIEW_DECIDED", title: "We took down the review you reported", body: "We looked at your report and took the review down.", link } });
    return { status: "ACTIONED" };
  }, TX);
}
