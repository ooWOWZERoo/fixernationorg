// The review request: a notice on the site and one email, saved together once per order line (review-requests.ts).
// The email is written when it's sent, so it goes to the current address and says only what's still true.
import { db } from "@/lib/db";
import { buildReviewRequestEmail } from "@/lib/emails/market-review";
import { siteOrigin } from "@/lib/site-origin";
import { NOT_NEEDED } from "./booking-notify";
import { LINE_SELECT, factsOf, reviewsOn } from "./review-base";
import { REVIEW_REQUEST_KIND, buyerReviewPath, checkEligibility } from "./review-core";

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Null when it isn't a review request. NOT_NEEDED when reviews are off, the buyer has reviewed it since, or the time to review has passed. */
export async function reviewRequestEmail(n: { kind: string; ref: string }) {
  if (n.kind !== REVIEW_REQUEST_KIND) return null;
  if (!(await reviewsOn())) return NOT_NEEDED;
  const line = await db.marketOrderLine.findUnique({ where: { id: n.ref }, select: { ...LINE_SELECT, subOrder: { select: { ...LINE_SELECT.subOrder.select, order: { select: { ...LINE_SELECT.subOrder.select.order.select, buyer: { select: { email: true } } } } } } } });
  if (!line || line.review || !line.reviewRequest) return NOT_NEEDED;
  const fit = checkEligibility(factsOf(line), line.reviewRequest.windowDays, new Date());
  if (!fit.ok) return NOT_NEEDED;
  return {
    to: line.subOrder.order.buyer.email,
    ...buildReviewRequestEmail({
      title: line.titleSnapshot, shop: line.subOrder.seller.displayName, service: line.type === "SERVICE", closesOn: day(fit.closesAt),
      simulated: line.subOrder.order.simulated, url: siteOrigin() + buyerReviewPath(line.id),
    }),
  };
}
