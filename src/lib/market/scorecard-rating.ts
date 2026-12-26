// The rating on a scorecard. Reviews (SP-M5e) aren't built on this branch, so there's nothing to read yet and the card says
// so. When MarketReview exists, this is the only function to change: return the published average in hundredths (4.62
// is 462) and how many reviews it comes from, for reviews published in the period.
import type { Period, RatingFact } from "./scorecard-core";

export async function loadRating(_sellerId: string, _period: Period): Promise<RatingFact> {
  return { available: false };
}
