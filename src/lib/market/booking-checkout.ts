// Starts a booking checkout: the order is saved and the time held together, and only then is Stripe
// asked for a page to pay the deposit on. Everything after that is the same code as for goods.
import { randomBytes } from "crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { bookingProblem, collectedPart, depositCentsFor } from "./booking-core";
import { bookingDay, bookingPath, bookingTime } from "./booking-text";
import { holdSlot, openDepositPayment } from "./bookings";
import { checkOpenCheckouts, closeEarlierCheckouts, openPaymentPage } from "./checkout";
import { priceRefusalMessage, taxCodeFor, type CheckoutViewer } from "./checkout-core";
import { errorKind } from "./connect-errors";
import { acceptBuyerTerms } from "./documents";
import { BuyerError, TermsNotConfiguredError } from "./errors";
import { marketEnv } from "./flags";
import { isProduction } from "./flags-core";
import { checkoutExpiresAt } from "./gateway/checkout";
import type { StripeGateway } from "./gateway/types";
import { priceCart } from "./pricing";
import { requireRehearsal } from "./rehearsal";
import { releaseExpiredReservations } from "./reservations";
import { stripeReturnOrigin } from "./return-origin";
import { getMarketRules } from "./rules";
import { validateServiceAddress } from "./service-address";
import { effectiveCancelFreeHours } from "./slots-core";
import { withBookingTerms } from "./terms-snapshot";
import { resolveLineTerms } from "./terms-store";

/** How many overdue checkouts with this seller a buyer waits for us to clear before their own starts. */
const LAZY_RELEASE_LIMIT = 5;

const SERVICE_SELECT = {
  id: true, sellerId: true, categoryId: true, type: true, status: true, title: true, slug: true, priceCents: true, currency: true, taxCode: true,
  category: { select: { active: true, taxCode: true, requiresCredential: true, parent: { select: { active: true, taxCode: true, requiresCredential: true } } } },
  serviceDetail: { select: { depositBps: true, cancelFreeHours: true, cancelPolicyNote: true } },
  territories: { select: { territory: { select: { scope: true, status: true, state: true, county: true, city: true, zip: true } } } },
  seller: {
    select: {
      id: true, displayName: true, status: true, tier: true, isTest: true, timezone: true, ownerUserId: true, agreementAcceptedVersion: true,
      stripeAccountId: true, stripeDetailsSubmitted: true, stripeTransfersActive: true, stripeRequirementsDue: true, stripeSyncedAt: true, stripeSimulated: true,
      members: { select: { userId: true } },
      credentials: { where: { status: "VERIFIED" }, select: { kind: true, status: true, jurisdiction: true, expiresAt: true, verifiedAt: true } },
    },
  },
} satisfies Prisma.MarketListingSelect;

/** A service and what stops this person booking it, if anything. Null when there's no such listing. */
export async function loadService(client: Prisma.TransactionClient, where: { id: string } | { slug: string }, a: { buyerId: string | null; simulated: boolean; now: Date }) {
  const listing = await client.marketListing.findUnique({ where, select: SERVICE_SELECT });
  if (!listing) return null;
  const accounts = a.buyerId ? await client.affiliateAssignment.findMany({ where: { userId: a.buyerId, stripeConnectId: { not: null } }, select: { stripeConnectId: true } }) : [];
  const viewer: CheckoutViewer = { buyerId: a.buyerId, buyerPayoutAccounts: accounts.flatMap((x) => (x.stripeConnectId ? [x.stripeConnectId] : [])), production: isProduction(marketEnv()), simulated: a.simulated };
  const { seller, serviceDetail } = listing;
  const states = listing.territories.map((t) => t.territory).filter((t) => t.status !== "INACTIVE").map((t) => t.state);
  const candidate = { listing, states, category: listing.category, depositBps: serviceDetail?.depositBps ?? null, seller: { ...seller, memberUserIds: seller.members.map((m) => m.userId) } };
  return {
    listing,
    depositCents: depositCentsFor(listing.priceCents, serviceDetail?.depositBps ?? 0),
    /** With a state, a license only counts there. Without one, it has to cover a state the service is offered in. */
    problem: (state?: string) => bookingProblem(candidate, viewer, a.now, { state }),
  };
}

export interface StartBookingInput {
  listingId: string;
  startAt: Date;
  /** As typed. Checked here. */
  address: unknown;
  promoCode: string | null;
  /** What the buyer was looking at. Only compared with ours, never charged. */
  expectedPriceCents: number;
  expectedDepositCents: number;
  /** The free cancellation hours on their page. Left out by a page opened before this was sent. */
  expectedCancelFreeHours?: number;
  terms: { documentId: string; bodyHash: string };
  buyer: { id: string; email: string | null };
  by: AuditBy;
  userAgent: string | null;
}

export interface StartBookingDeps {
  gateway: StripeGateway;
  automaticTax: boolean;
  now?: Date;
}

/** The order, its line, the held time and the deposit to pay, saved together or not at all. */
async function createBooking(input: StartBookingInput, deps: StartBookingDeps, now: Date, expiresAt: Date, rehearsal: boolean) {
  const { buyer, by } = input;
  const simulated = deps.gateway.kind === "simulated";
  return db.$transaction(async (tx) => {
    await checkOpenCheckouts(tx, buyer.id);
    const service = await loadService(tx, { id: input.listingId }, { buyerId: buyer.id, simulated, now });
    const problem = service ? service.problem() : { code: "not_bookable", message: "This service can't be booked right now." };
    if (!service || problem) throw new BuyerError(problem!.code, problem!.message);
    const { listing, depositCents } = service;
    const detail = listing.serviceDetail!;

    const where = validateServiceAddress(listing, input.address);
    if (!where.ok) throw new BuyerError("address_" + where.code, where.message, 400);
    const there = service.problem(where.address.state);
    if (there) throw new BuyerError(there.code, there.code === "credential_missing" ? "This seller doesn't have a current license for " + where.address.state + ", so they can't take a booking there." : there.message);
    if (listing.priceCents !== input.expectedPriceCents || depositCents !== input.expectedDepositCents) {
      throw new BuyerError("price_changed", "The price or the deposit changed since you opened this page. Reload it to see the new one.");
    }

    const { cancelFreeHours: ruleHours } = await getMarketRules(["cancelFreeHours"], tx);
    const cancelFreeHours = effectiveCancelFreeHours(detail.cancelFreeHours, ruleHours);
    if (input.expectedCancelFreeHours !== undefined && input.expectedCancelFreeHours !== cancelFreeHours) {
      throw new BuyerError("cancel_terms_changed", "The free cancellation time changed since you opened this page. Reload it to see the new one.");
    }
    const terms = withBookingTerms(await resolveLineTerms({ seller: listing.seller, listing, at: now }, tx), {
      depositBps: detail.depositBps, depositCents, cancelFreeHours, cancelPolicyNote: detail.cancelPolicyNote,
    });
    const { takeRateBps } = terms.snapshot.terms;
    if (takeRateBps === null) throw new TermsNotConfiguredError();
    const priced = priceCart({ lines: [{ lineId: listing.id, sellerId: listing.sellerId, quantity: 1, unitPriceCents: listing.priceCents, terms: { ...terms.snapshot.terms, takeRateBps }, shippingProfile: null }] });
    if (!priced.ok) throw new BuyerError("not_bookable", priceRefusalMessage(priced.refusal, () => listing.seller.displayName));
    const [p] = priced.lines;

    const line = {
      listingId: listing.id, titleSnapshot: listing.title, type: "SERVICE" as const, quantity: 1, unitPriceCents: listing.priceCents, grossCents: p.grossCents,
      platformFeeCents: p.platformFeeCents, fixedFeeShareCents: p.fixedFeeShareCents, termsSnapshot: terms.snapshot as unknown as Prisma.InputJsonValue, termsHash: terms.termsHash,
    };
    const part = { itemsCents: p.grossCents, platformFeeCents: p.platformFeeCents, fixedFeeCents: p.fixedFeeShareCents, lines: [line] };
    const earned = collectedPart(part, depositCents);
    const order = await tx.marketOrder.create({
      data: {
        // The full price, and what is charged now. The balance comes later (SP-M4c).
        buyerId: buyer.id, subtotalCents: p.grossCents, shippingCents: 0, totalCents: depositCents, taxCalculated: deps.automaticTax, simulated,
        transferGroup: "mkt_" + randomBytes(16).toString("hex"), expiresAt,
        subOrders: {
          create: {
            sellerId: listing.sellerId, itemsCents: part.itemsCents, shippingCents: 0, platformFeeCents: part.platformFeeCents, fixedFeeCents: part.fixedFeeCents,
            // Shown to people, never used to pay: what the seller makes on the deposit.
            sellerNetCents: earned.itemsCents - earned.platformFeeCents - earned.fixedFeeCents, lines: { create: line },
          },
        },
      },
      include: { subOrders: { include: { lines: true } } },
    });
    const [saved] = order.subOrders[0].lines;
    const booking = await holdSlot(tx, { orderLineId: saved.id, startAt: input.startAt, serviceAddress: where.address, depositCents, holdExpiresAt: expiresAt, by, now });
    if (booking.cancelFreeHours !== cancelFreeHours) throw new BuyerError("price_changed", "The seller just changed their terms. Reload the page and read them again.");
    const payment = await openDepositPayment(tx, { bookingId: booking.id, simulated, now });
    await acceptBuyerTerms(tx, { ...input.terms, userId: buyer.id, orderId: order.id, ip: by.ip, userAgent: input.userAgent }, by);
    // The address stays out of this, and out of every other audit entry.
    await marketAuditTx(tx, "market.checkout.created", {
      ...by, resource: "MarketOrder", resourceId: order.id,
      metadata: { paymentId: payment.id, bookingId: booking.id, kind: "DEPOSIT", priceCents: p.grossCents, totalCents: depositCents, expiresAt, simulated, ...(rehearsal ? { rehearsal } : {}) },
    });
    return { order, payment, line: saved, booking, listing };
  }, { timeout: 20_000, maxWait: 5_000 });
}

export async function startBookingCheckout(input: StartBookingInput, deps: StartBookingDeps): Promise<{ url: string; orderId: string; bookingId: string }> {
  const { gateway } = deps;
  const seller = await db.marketListing.findUnique({ where: { id: input.listingId }, select: { sellerId: true } });
  const rehearsal = await requireRehearsal({ buyerId: input.buyer.id, ip: input.by.ip, sellerIds: async () => (seller ? [seller.sellerId] : []) });
  // Q8: the deposit is too small a part of the sale to say what a code should do to it.
  if (input.promoCode?.trim()) throw new BuyerError("promo_not_for_bookings", "Promo codes don't work on bookings. Remove it to go on.", 400);
  const { reservationMinutes } = await getMarketRules(["reservationMinutes"]);
  const origin = stripeReturnOrigin();
  await closeEarlierCheckouts(gateway, input, deps.now);
  // The time may be held by someone who never paid. Stripe has to close their page before it's free, and that can't wait for the daily run.
  if (seller) {
    await releaseExpiredReservations({ loadGateway: async () => gateway, bookingSellerId: seller.sellerId, limit: LAZY_RELEASE_LIMIT, now: deps.now })
      .catch((err) => console.error("[market] overdue bookings weren't cleared:", errorKind(err)));
  }

  const now = deps.now ?? new Date();
  // The hold and the payment page end at the same moment.
  const expiresAt = checkoutExpiresAt(now, reservationMinutes);
  const created = await createBooking(input, deps, now, new Date(expiresAt * 1000), rehearsal);
  const { order, payment, line, booking, listing } = created;
  const full = booking.balanceCents === 0;
  const url = await openPaymentPage(gateway, created, {
    lines: [{
      name: (full ? "" : "Deposit: ") + listing.title + ", " + bookingDay(booking.startAt, booking.timezone) + " at " + bookingTime(booking.startAt, booking.timezone),
      unitAmountCents: payment.amountCents, quantity: 1, taxCode: taxCodeFor(listing), metadata: { marketLineId: line.id },
    }],
    customerEmail: input.buyer.email,
    successUrl: origin + bookingPath(booking.id) + "?checkout=success",
    cancelUrl: origin + "/market/l/" + encodeURIComponent(listing.slug) + "?checkout=canceled",
    expiresAt,
    collectShippingAddress: false,
    automaticTax: deps.automaticTax,
    discount: null,
    userId: input.buyer.id,
    failed: "We couldn't open the payment page. You haven't been charged. Try again in a minute.",
  });
  return { url, orderId: order.id, bookingId: booking.id };
}
