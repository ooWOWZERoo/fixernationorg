// The rating on a scorecard, from the reviews the shop has showing (SP-M5e). Reads only. A review belongs to the period it was
// published in: the day an admin approved it, or the day it was written when reviews aren't checked first.
import { db } from "@/lib/db";
import { ratingFact, type Period, type RatingFact } from "./scorecard-core";

/** Reviews of simulated orders are left out, unless every paid order in the period was simulated. That is the same rule as for cases. */
export async function loadRating(sellerId: string, period: Period, simulatedOnly: boolean): Promise<RatingFact> {
  const published = { gte: period.start, lt: period.end };
  const rows = await db.marketReview.groupBy({
    by: ["rating"],
    where: {
      sellerId,
      status: "PUBLISHED",
      ...(simulatedOnly ? {} : { simulated: false }),
      OR: [{ moderatedAt: published }, { moderatedAt: null, createdAt: published }],
    },
    _count: { _all: true },
  });
  return ratingFact(rows.map((r) => ({ rating: r.rating, count: r._count._all })));
}
