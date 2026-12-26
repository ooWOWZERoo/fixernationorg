// Asks buyers to review what they bought: one notice on the site and one email for each order line, after it was delivered or
// done. Every buyer who can write the review is asked, whatever happened since: a refund, a case or a dispute changes nothing.
// Nothing is offered for a review and nothing is asked twice, which the database makes sure of (MarketReviewRequest is unique per line).
// It changes no order and moves no money, so it stops while the marketplace or a review policy value is off.
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { errorKind } from "./connect-errors";
import { sendPendingMarketNotifications } from "./order-notify";
import { LINE_SELECT, factsOf, reviewsOn } from "./review-base";
import { REVIEW_REQUEST_KIND, REVIEW_REQUEST_TYPE, buyerReviewPath, checkEligibility, requestText } from "./review-core";
import { ownSellerIds } from "./seller-access";

export interface RequestReport {
  /** The marketplace or a review policy value is off, so nobody was looked at. */
  off: boolean;
  asked: number;
  failed: number;
  more: boolean;
}

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** False when another run asked first, or the line has been reviewed or stopped being reviewable. */
export async function askAboutLine(lineId: string, windowDays: number, now: Date): Promise<boolean> {
  const line = await db.marketOrderLine.findUnique({ where: { id: lineId }, select: LINE_SELECT });
  if (!line || line.review || line.reviewRequest) return false;
  const fit = checkEligibility(factsOf(line), windowDays, now);
  if (!fit.ok) return false;
  const buyerId = line.subOrder.order.buyerId;
  // Someone who works for the shop can't review its work, so they aren't asked. The row stops us looking again.
  const skipped = (await ownSellerIds(buyerId, [line.subOrder.sellerId])).size > 0;
  try {
    await db.$transaction(async (tx) => {
      await tx.marketReviewRequest.create({ data: { orderLineId: line.id, windowDays, skipped } });
      if (skipped) return;
      const text = requestText({ title: line.titleSnapshot, shop: line.subOrder.seller.displayName, service: line.type === "SERVICE", closesOn: day(fit.closesAt) });
      await tx.notification.create({ data: { userId: buyerId, type: REVIEW_REQUEST_TYPE, title: text.title, body: text.body, link: buyerReviewPath(line.id) } });
      await tx.marketNotification.createMany({ data: [{ kind: REVIEW_REQUEST_KIND, ref: line.id, orderId: line.subOrder.orderId, subOrderId: line.subOrder.id, nextAttemptAt: new Date() }], skipDuplicates: true });
    }, { timeout: 30_000, maxWait: 10_000 });
    return !skipped;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}

/** Lines that became reviewable, aren't reviewed and haven't been asked about, oldest first. */
const waiting = (since: Date): Prisma.MarketOrderLineWhereInput => ({
  review: null,
  reviewRequest: null,
  AND: [
    { subOrder: { order: { paidAt: { not: null } } } },
    {
      OR: [
        { type: { not: "SERVICE" }, subOrder: { status: { in: ["DELIVERED", "COMPLETED", "REFUNDED"] }, deliveredAt: { gte: since } } },
        { type: "SERVICE", booking: { status: "COMPLETED", OR: [{ completedAt: { gte: since } }, { completedAt: null, endAt: { gte: since } }] } },
      ],
    },
  ],
});

/** A missed run is made up for by the next one, as long as the review window is still open. Safe to run twice at once. */
export async function requestReviews(opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<RequestReport> {
  const { now = new Date(), limit = 100, budgetMs = 20_000 } = opts;
  const report: RequestReport = { off: false, asked: 0, failed: 0, more: false };
  const policy = await reviewsOn();
  if (!policy) return { ...report, off: true };
  const stopAt = Date.now() + budgetMs;
  const since = new Date(now.getTime() - policy.windowDays * 86_400_000);
  const lines = await db.marketOrderLine.findMany({ where: waiting(since), orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit + 1, select: { id: true } });
  report.more = lines.length > limit;
  for (const { id } of lines.slice(0, limit)) {
    if (Date.now() > stopAt) {
      report.more = true;
      break;
    }
    try {
      if (await askAboutLine(id, policy.windowDays, now)) report.asked += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] review request not saved:", id, errorKind(err));
    }
  }
  // Also the ones an earlier run couldn't send.
  await sendPendingMarketNotifications({ kinds: [REVIEW_REQUEST_KIND], limit: limit * 2, stopAt }).catch((err) => console.error("[market] review requests not sent yet:", errorKind(err)));
  return report;
}

/** For the hourly job, which does more than this: a problem here never fails it. */
export async function tryRequestReviews(opts: Parameters<typeof requestReviews>[0] = {}): Promise<RequestReport | null> {
  try {
    return await requestReviews(opts);
  } catch (err) {
    console.error("[market] review requests weren't checked:", errorKind(err));
    return null;
  }
}
