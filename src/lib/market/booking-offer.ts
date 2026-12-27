// What the public listing page needs so a visitor can book. Only made when booking is open.
import { db } from "@/lib/db";
import { loadService } from "./booking-checkout";
import { isSimulatedGateway } from "./connect";
import { buyerTermsUsable, latestBuyerTerms } from "./documents";
import { isDraftLabelled } from "./draft-label";
import { getMarketFlags } from "./flags";
import { asksForCounty } from "./service-address";
import { readRule } from "./rules";
import { effectiveCancelFreeHours, zoneLabel } from "./slots-core";

export interface BookingOffer {
  /** The one id a service page carries, for asking which times are open. Like a cart option's id, it's only here when it can be booked. */
  listingId: string;
  slug: string;
  priceCents: number;
  depositCents: number;
  zone: string;
  timezone: string;
  /** The cutoff this booking would get: the listing's own, or ours when it has none. */
  cancelFreeHours: number;
  asksForCounty: boolean;
  automaticTax: boolean;
  simulated: boolean;
  signedIn: boolean;
  /** Only for someone signed in. Null when there are no terms a buyer can agree to. */
  terms: { id: string; version: number; title: string; body: string; bodyHash: string; draft: boolean } | null;
}

/** The offer, or why there isn't one. */
export async function loadBookingOffer(slug: string, buyerId: string | null): Promise<{ offer: BookingOffer; note: null } | { offer: null; note: string }> {
  const [simulated, flags] = await Promise.all([isSimulatedGateway(), getMarketFlags()]);
  const service = await loadService(db, { slug }, { buyerId, simulated, now: new Date() });
  const problem = service?.problem();
  if (!service || problem) return { offer: null, note: problem?.message ?? "This service can't be booked right now." };
  const { listing, depositCents } = service;
  const ruleHours = await readRule("cancelFreeHours");
  // Booking fails without the rule, so there's nothing to offer.
  if (ruleHours === null) return { offer: null, note: "This service can't be booked right now." };
  const doc = buyerId ? await latestBuyerTerms() : null;
  return {
    note: null,
    offer: {
      listingId: listing.id, slug, priceCents: listing.priceCents, depositCents, zone: zoneLabel(listing.seller.timezone), timezone: listing.seller.timezone,
      cancelFreeHours: effectiveCancelFreeHours(listing.serviceDetail?.cancelFreeHours ?? null, ruleHours), asksForCounty: asksForCounty(listing),
      automaticTax: flags.automaticTax, simulated, signedIn: buyerId !== null,
      terms: doc && buyerTermsUsable(doc) ? { id: doc.id, version: doc.version, title: doc.title, body: doc.body, bodyHash: doc.bodyHash, draft: isDraftLabelled(doc.body) } : null,
    },
  };
}
