// Listing reports. A signed-in person tells us about a listing; an admin looks at them grouped by listing and
// either dismisses them or takes the listing off the shop through the same path as any other takedown. Nothing is
// hidden automatically, however many reports come in. The reporter is shown to admins only, and never to an admin who
// owns or works for the shop. That admin can't close the reports either.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import { listingSearchWhere } from "./listing-search-core";
import { forceUnpublish } from "./moderation";
import { getPolicy } from "./policy";
import { REPORT_ACK, REPORT_LIMIT, compareRank, rankGroup, reportInputSchema, reportRateKey, type ReportReason } from "./report-rules";
import { isSellerSelf, ownSellerIds } from "./seller-access";

const TX = { timeout: 20_000, maxWait: 10_000 };
const RESOURCE = "MarketListingReport";
const duplicate = () => new MarketRuleError("report_duplicate", "You've already reported this listing. We're looking at it.", 409);

const ownShop = () => new MarketRuleError("report_self", "This report is about a shop you own or work for. Ask another admin to handle it.", 403);

export interface Reporter {
  id: string;
  email: string | null;
}

/** Files one report for a listing the public can see. The seller is never told who sent it. */
export async function submitReport(reporter: Reporter, slug: string, raw: unknown, opts: { includeTestSellers: boolean; ip: string | null }): Promise<{ message: string }> {
  const parsed = reportInputSchema.safeParse(raw);
  if (!parsed.success) throw new MarketRuleError("report_invalid", parsed.error.issues[0]?.message ?? "Please check the form.", 400);
  const input = parsed.data;
  const listing = await db.marketListing.findFirst({ where: { ...listingSearchWhere({ includeTestSellers: opts.includeTestSellers }), slug }, select: { id: true, sellerId: true } });
  if (!listing) throw new MarketRuleError("listing_not_found", "That listing isn't available.", 404);
  if (await isSellerSelf(reporter.id, listing.sellerId)) throw new MarketRuleError("report_own_shop", "This is your own shop's listing, so there's no need to report it. You can change it or take it down from your seller page.", 409);
  const already = await db.marketListingReport.count({ where: { listingId: listing.id, reporterUserId: reporter.id, status: "OPEN" } });
  if (already > 0) throw duplicate();
  const rl = await checkRateLimit(reportRateKey(reporter.id), REPORT_LIMIT.max, REPORT_LIMIT.windowMs);
  if (!rl.allowed) throw new MarketRuleError("report_rate_limited", "You've sent a lot of reports today. Try again tomorrow.", 429);
  try {
    await db.$transaction(async (tx) => {
      const row = await tx.marketListingReport.create({ data: { listingId: listing.id, reporterUserId: reporter.id, reason: input.reason, details: input.details ?? "" }, select: { id: true } });
      await marketAuditTx(tx, "market.report.submitted", {
        actor: { id: reporter.id, email: reporter.email }, ip: opts.ip, resource: RESOURCE, resourceId: row.id,
        metadata: { listingId: listing.id, reason: input.reason },
      });
    }, TX);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw duplicate();
    throw err;
  }
  return { message: REPORT_ACK };
}

// ---- the admin queue -----------------------------------------------------------------

export interface ReportGroup {
  listing: { id: string; title: string; slug: string; status: string; seller: { id: string; displayName: string; isTest: boolean } };
  openCount: number;
  urgent: boolean;
  raised: boolean;
  /** The admin looking owns or works for this shop: no reporter is included and they can't act on it. */
  ownShop: boolean;
  reports: { id: string; reason: ReportReason; details: string; createdAt: string; reporter: { id: string; name: string | null; email: string } | null }[];
}

const OPEN_LIMIT = 1000;

/** Open reports grouped by listing. UNSAFE and IP claims come first; the count only moves a listing up once it reaches the policy threshold. */
export async function listReportGroups(adminId: string): Promise<{ groups: ReportGroup[]; threshold: number | null; truncated: boolean }> {
  const [policy, rows] = await Promise.all([
    getPolicy("reports.priorityThreshold"),
    db.marketListingReport.findMany({
      where: { status: "OPEN" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: OPEN_LIMIT + 1,
      select: {
        id: true, reason: true, details: true, createdAt: true,
        reporter: { select: { id: true, name: true, email: true } },
        listing: { select: { id: true, title: true, slug: true, status: true, seller: { select: { id: true, displayName: true, isTest: true } } } },
      },
    }),
  ]);
  const threshold = policy.configured && typeof policy.value === "number" ? policy.value : null;
  const own = await ownSellerIds(adminId, [...new Set(rows.map((r) => r.listing.seller.id))]);
  const byListing = new Map<string, ReportGroup>();
  for (const r of rows.slice(0, OPEN_LIMIT)) {
    const g = byListing.get(r.listing.id) ?? { listing: r.listing, openCount: 0, urgent: false, raised: false, ownShop: own.has(r.listing.seller.id), reports: [] };
    g.reports.push({ id: r.id, reason: r.reason, details: r.details, createdAt: r.createdAt.toISOString(), reporter: g.ownShop ? null : r.reporter });
    byListing.set(r.listing.id, g);
  }
  const ranked = [...byListing.values()].map((g) => {
    const rank = rankGroup(g.reports.map((r) => ({ reason: r.reason, createdAt: new Date(r.createdAt) })), threshold);
    return { g: { ...g, openCount: g.reports.length, urgent: rank.urgent, raised: rank.raised }, rank };
  });
  ranked.sort((a, b) => compareRank(a.rank, b.rank) || a.g.listing.id.localeCompare(b.g.listing.id));
  return { groups: ranked.map((r) => r.g), threshold, truncated: rows.length > OPEN_LIMIT };
}

export async function listRecentlyClosed() {
  const rows = await db.marketListingReport.findMany({
    where: { status: { in: ["ACTIONED", "DISMISSED"] } },
    orderBy: [{ resolvedAt: "desc" }, { id: "asc" }],
    take: 50,
    select: { id: true, reason: true, status: true, resolution: true, resolvedAt: true, listing: { select: { id: true, title: true } } },
  });
  return rows.map((r) => ({ id: r.id, reason: r.reason, status: r.status, resolution: r.resolution, resolvedAt: r.resolvedAt?.toISOString() ?? null, listing: r.listing }));
}

/** Closes the listing's open reports as not a problem. Pass a report id to close just that one. */
export async function dismissReports(by: AuditBy, adminId: string, listingId: string, resolution: string, reportId?: string): Promise<number> {
  const listing = await db.marketListing.findUnique({ where: { id: listingId }, select: { sellerId: true } });
  if (!listing) throw new MarketRuleError("listing_not_found", "That listing doesn't exist.", 404);
  if (await isSellerSelf(adminId, listing.sellerId)) throw ownShop();
  return db.$transaction(async (tx) => {
    const ids = await tx.marketListingReport.findMany({ where: { listingId, status: "OPEN", ...(reportId ? { id: reportId } : {}) }, select: { id: true } });
    if (ids.length === 0) throw new MarketRuleError("reports_not_open", "There are no open reports to close.", 409);
    const moved = await tx.marketListingReport.updateMany({
      where: { id: { in: ids.map((r) => r.id) }, status: "OPEN" },
      data: { status: "DISMISSED", resolvedBy: adminId, resolvedAt: new Date(), resolution },
    });
    await marketAuditTx(tx, "market.report.dismissed", { ...by, resource: "MarketListing", resourceId: listingId, metadata: { listingId, count: moved.count, reportIds: ids.map((r) => r.id), resolution } });
    return moved.count;
  }, TX);
}

/**
 * Takes the listing off the shop the way any admin takedown works (the seller is told, and can't put it back),
 * then closes its open reports as actioned. A listing that's already off the shop is not taken down twice.
 */
export async function takeDownReported(by: AuditBy, adminId: string, listingId: string, reason: string): Promise<number> {
  const listing = await db.marketListing.findUnique({ where: { id: listingId }, select: { sellerId: true, status: true, unpublishedBy: true } });
  if (!listing) throw new MarketRuleError("listing_not_found", "That listing doesn't exist.", 404);
  if (await isSellerSelf(adminId, listing.sellerId)) throw ownShop();
  if (listing.status === "APPROVED") await forceUnpublish(by, listingId, reason);
  else if (!(listing.status === "UNPUBLISHED" && listing.unpublishedBy === "ADMIN")) {
    throw new MarketRuleError("listing_not_live", "This listing isn't on the shop, so there's nothing to take off. Dismiss the reports instead.", 409);
  }
  return db.$transaction(async (tx) => {
    const ids = await tx.marketListingReport.findMany({ where: { listingId, status: "OPEN" }, select: { id: true } });
    const moved = await tx.marketListingReport.updateMany({
      where: { id: { in: ids.map((r) => r.id) }, status: "OPEN" },
      data: { status: "ACTIONED", resolvedBy: adminId, resolvedAt: new Date(), resolution: "Taken off the shop. " + reason },
    });
    await marketAuditTx(tx, "market.report.actioned", { ...by, resource: "MarketListing", resourceId: listingId, metadata: { listingId, count: moved.count, reportIds: ids.map((r) => r.id), reason } });
    return moved.count;
  }, TX);
}
