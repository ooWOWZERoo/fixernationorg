// Open times for a service, and holding one while the buyer pays. booking-checkout.ts holds a time, finalize.ts confirms it, and close-payment.ts gives it back.
import type { Booking, MarketPayment, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { dayColumn, lockSellerCalendar, storedDay } from "./availability";
import { BuyerError, MarketError } from "./errors";
import { marketEnv } from "./flags";
import { isProduction } from "./flags-core";
import { listingSearchWhere } from "./listing-search-core";
import { getMarketRules } from "./rules";
import type { CheckedServiceAddress } from "./service-address";
import { BLOCKING_STATUSES, MAX_DAYS_AHEAD, MAX_SLOT_DAYS, addDays, bookingOverlaps, effectiveCancelFreeHours, generateSlots, localDay, type SlotInput, type SlotList } from "./slots-core";

type Client = Prisma.TransactionClient;
type By = AuditBy | "system";
const DAY = 86_400_000;

/**
 * A hold nobody can still pay for. While its payment is open the buyer may be paying this minute, so it keeps
 * the slot until the payment is closed with Stripe first (closeOpenPayment), the same rule as stock reservations.
 */
const UNPAYABLE_HOLD = {
  status: "PENDING_PAYMENT",
  orderLine: { subOrder: { order: { payments: { none: { status: { in: ["OPEN", "PAID"] } } } } } },
} satisfies Prisma.BookingWhereInput;
const overdueHold = (now: Date): Prisma.BookingWhereInput => ({ ...UNPAYABLE_HOLD, holdExpiresAt: { lte: now } });

/**
 * A service that can be booked, or null. Same gates as checkout: approved, active seller, open category,
 * and no test sellers on production for anyone. A 0% deposit can't be booked (approved rules, Q2).
 * The caller checks the marketplace and booking switches.
 */
export function bookableListing(client: Client, listingId: string) {
  return client.marketListing.findFirst({
    where: { ...listingSearchWhere({ includeTestSellers: !isProduction(marketEnv()) }), id: listingId, type: "SERVICE", serviceDetail: { depositBps: { gt: 0 } } },
    select: { id: true, sellerId: true, seller: { select: { timezone: true } }, serviceDetail: { select: { durationMinutes: true, leadTimeHours: true, cancelFreeHours: true } } },
  });
}
type Bookable = NonNullable<Awaited<ReturnType<typeof bookableListing>>>;

async function slotInput(client: Client, listing: Bookable, from: string, to: string, now: Date): Promise<SlotInput> {
  const { sellerId } = listing;
  const { durationMinutes, leadTimeHours } = listing.serviceDetail!;
  // Wide enough for any time zone. generateSlots() does the exact work.
  const near = { gt: new Date(dayColumn(from).getTime() - 2 * DAY), lt: new Date(dayColumn(to).getTime() + 3 * DAY) };
  const [rules, exceptions, existingBookings] = await Promise.all([
    client.availabilityRule.findMany({ where: { sellerId, active: true } }),
    client.availabilityException.findMany({ where: { sellerId, date: { gte: dayColumn(from), lte: dayColumn(to) } } }),
    client.booking.findMany({
      where: { sellerId, status: { in: [...BLOCKING_STATUSES] }, endAt: { gt: near.gt }, startAt: { lt: near.lt }, NOT: overdueHold(now) },
      select: { startAt: true, endAt: true, status: true },
    }),
  ]);
  return { rules, exceptions: exceptions.map((e) => ({ ...e, date: storedDay(e.date) })), existingBookings, durationMinutes, leadTimeHours, tz: listing.seller.timezone, from, to, now };
}

/** Null when the listing can't be booked. Without dates it's the next 30 days on the seller's calendar. */
export async function loadSlots(listingId: string, range: { from?: string; to?: string }, now = new Date()): Promise<SlotList | null> {
  const listing = await bookableListing(db, listingId);
  if (!listing) return null;
  const from = range.from ?? localDay(listing.seller.timezone, now);
  const to = range.to ?? addDays(from, 29);
  return generateSlots(await slotInput(db, listing, from, to, now));
}

const actor = (by: By) => (by === "system" ? { actor: "system" as const } : by);

/**
 * Frees slots held by checkouts that ran out of time. Overdue holds block the slot in the database, so this runs before a
 * new booking is saved. It takes the seller's lock, so it never misses a payment that's being opened and isn't saved yet.
 */
export async function expireOverdueHolds(tx: Client, sellerId: string, now: Date): Promise<number> {
  await lockSellerCalendar(tx, sellerId);
  const due = await tx.booking.findMany({ where: { sellerId, ...overdueHold(now) }, select: { id: true } });
  let freed = 0;
  for (const { id } of due) if (await releaseHold(tx, { bookingId: id, outcome: "EXPIRED", by: "system" })) freed += 1;
  return freed;
}

export interface HoldInput {
  /** The order line this booking is for, saved earlier in the same transaction. The listing, seller, buyer and price come from it. */
  orderLineId: string;
  startAt: Date;
  /** From validateServiceAddress(). */
  serviceAddress: CheckedServiceAddress;
  depositCents: number;
  holdExpiresAt: Date;
  by: By;
  now: Date;
}

const notOpen = () => new BuyerError("slot_not_open", "That time isn't open any more. Pick another one.");
const taken = () => new BuyerError("slot_taken", "Someone just booked that time. Pick another one.");

/**
 * Holds a time for a buyer until holdExpiresAt. Run it in the transaction that saves the order, so a refusal
 * undoes the order too. Two buyers after one time: the seller's lock lets one in, and the exclusion constraint
 * would refuse the other even without it.
 */
export async function holdSlot(tx: Client, input: HoldInput): Promise<Booking> {
  const { startAt, now, depositCents, holdExpiresAt } = input;
  const line = await tx.marketOrderLine.findUniqueOrThrow({
    where: { id: input.orderLineId },
    select: { listingId: true, type: true, quantity: true, grossCents: true, subOrder: { select: { sellerId: true, order: { select: { buyerId: true } } } } },
  });
  const { sellerId } = line.subOrder;
  if (line.type !== "SERVICE" || line.quantity !== 1) throw new MarketError("booking_line", "A booking needs a single service on its order line.");
  if (!Number.isInteger(depositCents) || depositCents < 1 || depositCents > line.grossCents) throw new MarketError("booking_deposit", "The deposit must be above zero and no more than the price.");
  if (holdExpiresAt <= now) throw new MarketError("booking_hold", "The hold has to end in the future.");
  // Later than the calendar ever shows.
  if (startAt.getTime() > now.getTime() + (MAX_DAYS_AHEAD + MAX_SLOT_DAYS) * DAY) throw notOpen();

  await lockSellerCalendar(tx, sellerId);
  await expireOverdueHolds(tx, sellerId, now);

  const listing = await bookableListing(tx, line.listingId);
  if (!listing || listing.sellerId !== sellerId) throw new BuyerError("not_bookable", "This service can't be booked right now.");
  const day = localDay(listing.seller.timezone, startAt);
  const wanted = await slotInput(tx, listing, day, day, now);
  const slot = { startAt, endAt: new Date(startAt.getTime() + wanted.durationMinutes * 60_000) };
  if (bookingOverlaps(slot, wanted.existingBookings)) throw taken();
  if (!generateSlots(wanted).slots.some((s) => s.startAt.getTime() === startAt.getTime())) {
    throw notOpen();
  }
  const rules = await getMarketRules(["cancelFreeHours"], tx);

  let booking: Booking;
  try {
    booking = await tx.booking.create({
      data: {
        ...slot, orderLineId: input.orderLineId, listingId: listing.id, sellerId, buyerId: line.subOrder.order.buyerId, status: "PENDING_PAYMENT",
        timezone: listing.seller.timezone, serviceAddress: input.serviceAddress as unknown as Prisma.InputJsonValue,
        priceCents: line.grossCents, depositCents, balanceCents: line.grossCents - depositCents, holdExpiresAt,
        cancelFreeHours: effectiveCancelFreeHours(listing.serviceDetail!.cancelFreeHours, rules.cancelFreeHours),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes("Booking_one_at_a_time")) throw taken();
    throw err;
  }
  await marketAuditTx(tx, "market.booking.held", {
    ...actor(input.by), resource: "Booking", resourceId: booking.id,
    metadata: { sellerId, listingId: listing.id, startAt, endAt: slot.endAt, holdExpiresAt, depositCents },
  });
  return booking;
}

/**
 * The only way to open a deposit payment, the first one or another try. It waits for the seller's lock, reads the booking
 * again and refuses unless the time is still held, so an overdue hold can't be freed at the same moment a payment opens
 * for it. The payment ends when the hold does.
 */
export async function openDepositPayment(tx: Client, a: { bookingId: string; simulated: boolean; now: Date }): Promise<MarketPayment> {
  const { sellerId } = await tx.booking.findUniqueOrThrow({ where: { id: a.bookingId }, select: { sellerId: true } });
  await lockSellerCalendar(tx, sellerId);
  const booking = await tx.booking.findUniqueOrThrow({
    where: { id: a.bookingId },
    select: { status: true, holdExpiresAt: true, depositCents: true, orderLine: { select: { subOrder: { select: { orderId: true } } } } },
  });
  if (booking.status !== "PENDING_PAYMENT" || booking.holdExpiresAt === null || booking.holdExpiresAt <= a.now) {
    throw new BuyerError("hold_ended", "We're not holding that time any more. Pick a time again.");
  }
  const { orderId } = booking.orderLine.subOrder;
  const last = await tx.marketPayment.findFirst({ where: { orderId }, orderBy: { attempt: "desc" }, select: { attempt: true } });
  return tx.marketPayment.create({
    data: {
      orderId, kind: "DEPOSIT", attempt: (last?.attempt ?? 0) + 1, status: "OPEN", amountCents: booking.depositCents, totalCents: booking.depositCents,
      simulated: a.simulated, expiresAt: booking.holdExpiresAt,
    },
  });
}

/**
 * The deposit is in, so the time is the buyer's. However long ago the hold was due to end: it's still there, because
 * a time is only given back after its payment is closed.
 */
export async function confirmBooking(tx: Client, a: { bookingId: string; paymentId: string; by: By }): Promise<void> {
  const { count } = await tx.booking.updateMany({ where: { id: a.bookingId, status: "PENDING_PAYMENT" }, data: { status: "CONFIRMED" } });
  if (count !== 1) throw new MarketError("booking_not_held", "The time for this booking isn't on hold any more.");
  await marketAuditTx(tx, "market.booking.confirmed", { ...actor(a.by), resource: "Booking", resourceId: a.bookingId, metadata: { paymentId: a.paymentId } });
}

/**
 * Gives a held time back. Hold the seller's lock, and close the payment first, in the same transaction: while it's open or paid this
 * changes nothing and returns false. Also false when the booking isn't a hold any more, so whoever got there first wins.
 */
export async function releaseHold(tx: Client, a: { bookingId: string; outcome: "EXPIRED" | "CANCELED_BY_BUYER"; by: By }): Promise<boolean> {
  const { count } = await tx.booking.updateMany({ where: { ...UNPAYABLE_HOLD, id: a.bookingId }, data: { status: a.outcome } });
  if (count === 0) return false;
  await marketAuditTx(tx, "market.booking.released", { ...actor(a.by), resource: "Booking", resourceId: a.bookingId, metadata: { outcome: a.outcome } });
  return true;
}
