// What buyers and sellers see about a booking. Each is picked field by field, so fees, earnings
// and terms can't slip in. The address is only for the two people the booking is between.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { bookingWhen, type BookingState } from "./booking-text";
import { BUYER_ORDERS, ORDERS_PER_PAGE, PAID_PAYMENTS, isChecking, isLate } from "./order-views";
import type { CheckedServiceAddress } from "./service-address";
import { BLOCKING_STATUSES } from "./slots-core";

const ORDER = { select: { id: true, status: true, simulated: true, taxCents: true, taxCalculated: true, reviewReason: true, paidAt: true, createdAt: true, payments: PAID_PAYMENTS, refunds: { where: { status: { in: ["PROCESSING", "SUCCEEDED"] } }, select: { amountCents: true } } } } satisfies Prisma.MarketOrderDefaultArgs;
const SELECT = {
  id: true, status: true, startAt: true, endAt: true, timezone: true, priceCents: true, depositCents: true, balanceCents: true, cancelFreeHours: true, holdExpiresAt: true, serviceAddress: true,
  seller: { select: { displayName: true } },
  orderLine: { select: { titleSnapshot: true, subOrder: { select: { status: true, order: ORDER } } } },
} satisfies Prisma.BookingSelect;
type Row = Prisma.BookingGetPayload<{ select: typeof SELECT }>;

/** One line per part, as on an envelope. */
export function addressText(raw: unknown): string[] {
  const a = raw as Partial<CheckedServiceAddress> | null;
  if (!a?.line1) return [];
  return [a.line1, a.line2, a.city + ", " + a.state + " " + a.zip, a.county].filter((x): x is string => !!x);
}

function view(b: Row) {
  const { order, status: part } = b.orderLine.subOrder;
  // A refund in full doesn't change the booking itself until SP-M4c, so say it here.
  const status: BookingState = part === "REFUNDED" || order.status === "REFUNDED" ? "REFUNDED" : b.status;
  return {
    id: b.id, orderId: order.id, title: b.orderLine.titleSnapshot, seller: b.seller.displayName, status, late: isLate(order), checking: isChecking(order), simulated: order.simulated,
    /** Written out on the server, on the seller's clock, so it never differs in the browser. */
    when: bookingWhen(b), startAt: b.startAt.toISOString(),
    priceCents: b.priceCents, depositCents: b.depositCents, balanceCents: b.balanceCents, taxCents: order.taxCalculated ? order.taxCents : 0,
    paid: order.payments.length > 0, refundedCents: order.refunds.reduce((n, r) => n + r.amountCents, 0),
    cancelFreeHours: b.cancelFreeHours, holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null, bookedAt: order.createdAt.toISOString(),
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

export async function loadBuyerBooking(bookingId: string, buyerId: string): Promise<BookingView | null> {
  const row = await db.booking.findFirst({ where: { id: bookingId, buyerId }, select: SELECT });
  return row && view(row);
}

/** Where a booking's order is shown to its buyer. Null for an order of goods. */
export const bookingIdOfOrder = async (orderId: string, buyerId: string): Promise<string | null> =>
  (await db.booking.findFirst({ where: { buyerId, orderLine: { subOrder: { orderId } } }, select: { id: true } }))?.id ?? null;

export type BookingsView = "upcoming" | "all";
/** A seller hears about a booking once its deposit is in. Before that it's only a time that isn't free. */
const sold = (sellerId: string): Prisma.BookingWhereInput => ({ sellerId, orderLine: { subOrder: { order: { paidAt: { not: null } } } } });
const upcoming = (sellerId: string, now: Date): Prisma.BookingWhereInput => ({ ...sold(sellerId), status: { in: [...BLOCKING_STATUSES] }, endAt: { gt: now }, NOT: { orderLine: { subOrder: { status: "REFUNDED" } } } });

export async function loadBookingsSummary(sellerId: string, now = new Date()): Promise<{ upcoming: number; total: number }> {
  const [next, total] = await Promise.all([db.booking.count({ where: upcoming(sellerId, now) }), db.booking.count({ where: sold(sellerId) })]);
  return { upcoming: next, total };
}

/** With the address and the buyer's name, because the seller has to get there. The caller checks they're on this seller's team. */
export async function loadSellerBookings(sellerId: string, which: BookingsView, page: number, now = new Date()) {
  const where = which === "upcoming" ? upcoming(sellerId, now) : sold(sellerId);
  const [summary, total, rows] = await Promise.all([
    loadBookingsSummary(sellerId, now),
    db.booking.count({ where }),
    db.booking.findMany({
      where, orderBy: which === "upcoming" ? [{ startAt: "asc" }, { id: "asc" }] : [{ startAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * ORDERS_PER_PAGE, take: ORDERS_PER_PAGE, select: { ...SELECT, buyer: { select: { name: true } } },
    }),
  ]);
  return { summary, total, pages: Math.max(1, Math.ceil(total / ORDERS_PER_PAGE)), bookings: rows.map((r) => ({ ...view(r), buyer: r.buyer.name })) };
}
export type SellerBookings = Awaited<ReturnType<typeof loadSellerBookings>>;
