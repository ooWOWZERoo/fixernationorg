// What buyers and sellers see about a booking. Each is picked field by field, so fees, earnings
// and terms can't slip in. The address is only for the two people the booking is between.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { agreedCancelHours, buyerActions, cancelFreeUntil, cancelTerms, sellerActions, type BookingFacts } from "./booking-lifecycle-core";
import { bookingDay, bookingWhen, cancelText, dueText, type BookingState } from "./booking-text";
import { lineTerms } from "./finalize-core";
import { UNRECORDED_PAYMENT } from "./order-text";
import { BUYER_ORDERS, ORDERS_PER_PAGE, isChecking, isLate } from "./order-views";
import type { CheckedServiceAddress } from "./service-address";
import { BLOCKING_STATUSES } from "./slots-core";

const ORDER = { select: { id: true, status: true, simulated: true, taxCents: true, taxCalculated: true, reviewReason: true, paidAt: true, createdAt: true, payments: { where: { status: "PAID" }, select: { kind: true, totalCents: true, refundedCents: true } }, refunds: { where: { status: { in: ["PENDING", "PROCESSING", "SUCCEEDED"] } }, select: { status: true, amountCents: true } } } } satisfies Prisma.MarketOrderDefaultArgs;
const SELECT = {
  id: true, status: true, startAt: true, endAt: true, timezone: true, priceCents: true, depositCents: true, balanceCents: true, cancelFreeHours: true, holdExpiresAt: true, serviceAddress: true, balanceDueAt: true, confirmedByBuyerAt: true, autoReleaseAt: true,
  seller: { select: { displayName: true } },
  orderLine: { select: { id: true, titleSnapshot: true, termsSnapshot: true, subOrder: { select: { status: true, order: ORDER } } } },
} satisfies Prisma.BookingSelect;
type Row = Prisma.BookingGetPayload<{ select: typeof SELECT }>;

/** One line per part, as on an envelope. */
export function addressText(raw: unknown): string[] {
  const a = raw as Partial<CheckedServiceAddress> | null;
  if (!a?.line1) return [];
  return [a.line1, a.line2, a.city + ", " + a.state + " " + a.zip, a.county].filter((x): x is string => !!x);
}

/** A cancellation or a missed visit is what happened. A refund by our team after that, or instead of it, says more. */
function stateOf(b: Row): BookingState {
  const { order, status: part } = b.orderLine.subOrder;
  if (order.paidAt && part === "CANCELED") return b.status;
  return part === "REFUNDED" || order.status === "REFUNDED" ? "REFUNDED" : b.status;
}

/** What the buttons depend on. */
function factsOf(b: Row): BookingFacts {
  const { order } = b.orderLine.subOrder;
  return {
    status: order.paidAt ? stateOf(b) : "PENDING_PAYMENT", startAt: b.startAt, cancelFreeHours: agreedCancelHours(b.orderLine.termsSnapshot, b.cancelFreeHours), balanceDueAt: b.balanceDueAt, confirmedByBuyerAt: b.confirmedByBuyerAt,
    blocked: order.refunds.some((r) => r.status === "PENDING") || (order.reviewReason?.includes(UNRECORDED_PAYMENT) ?? false),
  };
}

function view(b: Row) {
  const { order } = b.orderLine.subOrder;
  const facts = factsOf(b);
  return {
    id: b.id, orderId: order.id, title: b.orderLine.titleSnapshot, seller: b.seller.displayName, status: stateOf(b), late: isLate(order), checking: isChecking(order), simulated: order.simulated,
    /** Written out on the server, on the seller's clock, so it never differs in the browser. */
    when: bookingWhen(b), startAt: b.startAt.toISOString(),
    priceCents: b.priceCents, depositCents: b.depositCents, balanceCents: b.balanceCents, taxCents: order.taxCalculated ? order.taxCents : 0,
    paid: order.payments.length > 0, balancePaid: order.payments.some((p) => p.kind === "BALANCE"),
    /** We have a second payment we couldn't match. Nobody should pay again. */
    balanceChecking: order.payments.length > 0 && (order.reviewReason?.includes(UNRECORDED_PAYMENT) ?? false),
    refundedCents: order.refunds.reduce((n, r) => n + (r.status === "PENDING" ? 0 : r.amountCents), 0),
    cancelFreeHours: facts.cancelFreeHours, holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null, bookedAt: order.createdAt.toISOString(),
    due: b.balanceDueAt && dueText(b.balanceDueAt, b.timezone), confirmed: b.confirmedByBuyerAt !== null,
    address: addressText(b.serviceAddress),
  };
}
export type BookingView = ReturnType<typeof view>;

/** Checkouts nobody paid for aren't bookings to a buyer, the same as for orders. */
const mine = (buyerId: string): Prisma.BookingWhereInput => ({ buyerId, orderLine: { subOrder: { order: BUYER_ORDERS } } });

export const hasBuyerBookings = async (buyerId: string): Promise<boolean> => (await db.booking.findFirst({ where: mine(buyerId), select: { id: true } })) !== null;

/** Null when this person has never booked anything. The address isn't in the list. */
export async function loadBuyerBookings(buyerId: string, page: number) {
  const where = mine(buyerId);
  const total = await db.booking.count({ where });
  if (total === 0) return null;
  const rows = await db.booking.findMany({ where, orderBy: [{ startAt: "desc" }, { id: "desc" }], skip: (page - 1) * ORDERS_PER_PAGE, take: ORDERS_PER_PAGE, select: SELECT });
  return { total, pages: Math.ceil(total / ORDERS_PER_PAGE), bookings: rows.map((r) => ({ ...view(r), address: [] as string[] })) };
}
export type BuyerBookings = NonNullable<Awaited<ReturnType<typeof loadBuyerBookings>>>;

export async function loadBuyerBooking(bookingId: string, buyerId: string, now = new Date()) {
  const row = await db.booking.findFirst({ where: { id: bookingId, buyerId }, select: SELECT });
  if (!row) return null;
  const facts = factsOf(row);
  return {
    ...view(row), can: buyerActions(facts, now), freeUntil: dueText(cancelFreeUntil(facts), row.timezone),
    /** Only while there is still something to cancel. */
    cancelText: (facts.status === "CONFIRMED" || facts.status === "PENDING_PAYMENT") && cancelTerms(facts, now) !== "started" ? cancelText({ ...facts, timezone: row.timezone }, now) : null,
    /** Canceled too late for a refund. The wait to pay the seller only starts when they keep it. */
    depositKept: row.status === "CANCELED_BY_BUYER" && row.autoReleaseAt !== null,
    /** What canceling in time gives back, tax included. */
    backCents: row.orderLine.subOrder.order.payments.reduce((n, p) => n + p.totalCents - p.refundedCents, 0),
  };
}
export type BuyerBooking = NonNullable<Awaited<ReturnType<typeof loadBuyerBooking>>>;

/** Where a booking's order is shown to its buyer. Null for an order of goods. */
export const bookingIdOfOrder = async (orderId: string, buyerId: string): Promise<string | null> =>
  (await db.booking.findFirst({ where: { buyerId, orderLine: { subOrder: { orderId } } }, select: { id: true } }))?.id ?? null;

export type BookingsView = "upcoming" | "all";
/** A seller hears about a booking once its deposit is in. Before that it's only a time that isn't free. */
const sold = (sellerId: string): Prisma.BookingWhereInput => ({ sellerId, orderLine: { subOrder: { order: { paidAt: { not: null } } } } });
/** Still open, even if the time has passed: the seller has to say how it went. */
const upcoming = (sellerId: string): Prisma.BookingWhereInput => ({ ...sold(sellerId), status: { in: [...BLOCKING_STATUSES] }, NOT: { orderLine: { subOrder: { status: "REFUNDED" } } } });

export async function loadBookingsSummary(sellerId: string): Promise<{ upcoming: number; total: number }> {
  const [next, total] = await Promise.all([db.booking.count({ where: upcoming(sellerId) }), db.booking.count({ where: sold(sellerId) })]);
  return { upcoming: next, total };
}

/** With the address and the buyer's name, because the seller has to get there. The caller checks they're on this seller's team. */
export async function loadSellerBookings(sellerId: string, which: BookingsView, page: number, now = new Date(), only: string | null = null) {
  const where = only ? { ...sold(sellerId), id: only } : which === "upcoming" ? upcoming(sellerId) : sold(sellerId);
  const [summary, total, rows] = await Promise.all([
    loadBookingsSummary(sellerId),
    db.booking.count({ where }),
    db.booking.findMany({
      where, orderBy: which === "upcoming" ? [{ startAt: "asc" }, { id: "asc" }] : [{ startAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * ORDERS_PER_PAGE, take: ORDERS_PER_PAGE, select: { ...SELECT, buyer: { select: { name: true } } },
    }),
  ]);
  return { summary, total, pages: Math.max(1, Math.ceil(total / ORDERS_PER_PAGE)), bookings: rows.map((r) => {
      const state = stateOf(r);
      return {
        ...view(r), buyer: r.buyer.name, can: sellerActions(factsOf(r), now), started: r.startAt < now,
        carriesCardFee: lineTerms(r.orderLine).processingPaidBy === "SELLER",
        payoutFrom: r.autoReleaseAt && state !== "REFUNDED" ? bookingDay(r.autoReleaseAt, r.timezone) : null,
      };
    }) };
}
export type SellerBookings = Awaited<ReturnType<typeof loadSellerBookings>>;
