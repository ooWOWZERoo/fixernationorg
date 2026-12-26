// What buyers and admins see about an order. The buyer's version is picked field
// by field, so fees, earnings, terms and internal notes can't slip into it.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { collectedCents, collectedPart } from "./booking-core";
import { overdueBookings } from "./booking-overdue";
import { bookingDay } from "./booking-text";
import { lineNetCents } from "./finalize-core";
import { isWithBank } from "./chargeback-check";
import { GOODS_PART } from "./order-changes";
import { UNRECORDED_PAYMENT } from "./order-text";
import { returnTermsFrom, returnText } from "./return-terms";
import { lineLeft, shippingLeft } from "./refund-core";

export const ORDERS_PER_PAGE = 20;

/** Abandoned checkouts aren't orders to a buyer. One that took their money is, however it ended. */
export const BUYER_ORDERS: Prisma.MarketOrderWhereInput = { OR: [{ status: { notIn: ["CANCELED", "EXPIRED"] } }, { payments: { some: { status: "PAID" } } }, { reviewReason: { contains: UNRECORDED_PAYMENT } }] };
export const PAID_PAYMENTS = { where: { status: "PAID" }, select: { id: true } } as const;
export const isLate = (o: { status: string; payments: unknown[] }) => (o.status === "EXPIRED" || o.status === "CANCELED") && o.payments.length > 0;
/** We have the buyer's money but couldn't match it to the order. An admin is on it. */
export const isChecking = (o: { reviewReason: string | null; payments: unknown[] }) => o.payments.length === 0 && (o.reviewReason?.includes(UNRECORDED_PAYMENT) ?? false);

/** Bookings have their own list. */
const GOODS_ORDER = { subOrders: { every: GOODS_PART } } satisfies Prisma.MarketOrderWhereInput;

/** Null when this person has never ordered anything. */
export async function loadBuyerOrders(buyerId: string, page: number) {
  const where = { buyerId, ...BUYER_ORDERS, ...GOODS_ORDER };
  const total = await db.marketOrder.count({ where });
  if (total === 0) return null;
  const rows = await db.marketOrder.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * ORDERS_PER_PAGE,
    take: ORDERS_PER_PAGE,
    select: {
      id: true, status: true, totalCents: true, simulated: true, createdAt: true, reviewReason: true, payments: PAID_PAYMENTS,
      subOrders: { orderBy: { id: "asc" }, select: { seller: { select: { displayName: true } }, lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } } } },
    },
  });
  return {
    total,
    pages: Math.ceil(total / ORDERS_PER_PAGE),
    orders: rows.map((o) => ({
      id: o.id, status: o.status, late: isLate(o), checking: isChecking(o), totalCents: o.totalCents, simulated: o.simulated, createdAt: o.createdAt.toISOString(),
      sellers: o.subOrders.map((s) => s.seller.displayName),
      items: o.subOrders.flatMap((s) => s.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity }))),
    })),
  };
}

export const hasBuyerOrders = async (buyerId: string): Promise<boolean> => (await db.marketOrder.findFirst({ where: { buyerId, ...BUYER_ORDERS, ...GOODS_ORDER }, select: { id: true } })) !== null;

export async function loadBuyerOrder(orderId: string, buyerId: string) {
  const o = await db.marketOrder.findFirst({
    where: { id: orderId, buyerId },
    select: {
      id: true, status: true, simulated: true, createdAt: true, paidAt: true, expiresAt: true, taxCalculated: true, promoCode: true, refunds: { where: { status: { in: ["PROCESSING", "SUCCEEDED"] } }, select: { amountCents: true } },
      subtotalCents: true, shippingCents: true, discountCents: true, taxCents: true, totalCents: true, reviewReason: true, payments: PAID_PAYMENTS,
      subOrders: {
        orderBy: { id: "asc" },
        select: {
          id: true, status: true, shippingCents: true, handlingDays: true, shippedAt: true, deliveredAt: true, carrier: true, trackingNumber: true,
          seller: { select: { displayName: true } },
          lines: { orderBy: { id: "asc" }, select: { id: true, variantId: true, titleSnapshot: true, quantity: true, grossCents: true, termsSnapshot: true } },
        },
      },
    },
  });
  if (!o) return null;
  const { payments: _payments, reviewReason: _reason, refunds, subOrders, createdAt, paidAt, expiresAt, ...rest } = o;
  return {
    ...rest,
    refundedCents: refunds.reduce((n, r) => n + r.amountCents, 0),
    late: isLate(o),
    checking: isChecking(o),
    /** Their bank is looking at the payment. That is all a buyer hears about a dispute. */
    withBank: await isWithBank(o.id),
    createdAt: createdAt.toISOString(),
    paidAt: paidAt?.toISOString() ?? null,
    expiresAt: expiresAt.toISOString(),
    parts: subOrders.map(({ seller, shippedAt, deliveredAt, lines, ...s }) => ({
      ...s,
      /** The terms stay here, because they have our fees in them. Only the return terms go to the buyer. */
      lines: lines.map(({ termsSnapshot, ...l }) => ({ ...l, returns: returnText(returnTermsFrom(termsSnapshot)) })),
      seller: seller.displayName, shippedAt: shippedAt?.toISOString() ?? null, deliveredAt: deliveredAt?.toISOString() ?? null,
    })),
  };
}

export type BuyerOrder = NonNullable<Awaited<ReturnType<typeof loadBuyerOrder>>>;
export type BuyerOrders = NonNullable<Awaited<ReturnType<typeof loadBuyerOrders>>>;

const NEEDS_REVIEW: Prisma.MarketOrderWhereInput = { OR: [{ reviewReason: { not: null } }, { subOrders: { some: { holds: { some: { releasedAt: null } } } } }] };

export async function loadAdminOrders(a: { view: "all" | "review" | "overdue"; page: number; now?: Date }) {
  const overdue: Prisma.MarketOrderWhereInput = { subOrders: { some: { lines: { some: { booking: await overdueBookings(a.now ?? new Date()) } } } } };
  const where = { all: {}, review: NEEDS_REVIEW, overdue }[a.view];
  const [total, reviewCount, overdueCount, rows] = await Promise.all([
    db.marketOrder.count({ where }),
    db.marketOrder.count({ where: NEEDS_REVIEW }),
    db.marketOrder.count({ where: overdue }),
    db.marketOrder.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (a.page - 1) * ORDERS_PER_PAGE,
      take: ORDERS_PER_PAGE,
      select: {
        id: true, status: true, totalCents: true, simulated: true, createdAt: true, reviewReason: true,
        buyer: { select: { name: true, email: true } },
        payments: { orderBy: { attempt: "desc" }, take: 1, select: { status: true, processingFeeCents: true } },
        subOrders: { orderBy: { id: "asc" }, select: { seller: { select: { displayName: true } }, lines: { where: { booking: { isNot: null } }, select: { booking: { select: { startAt: true, timezone: true } } } }, _count: { select: { holds: { where: { releasedAt: null } } } } } },
      },
    }),
  ]);
  return {
    total, reviewCount, overdueCount, page: a.page, pageSize: ORDERS_PER_PAGE,
    orders: rows.map(({ subOrders, payments, ...o }) => ({
      ...o,
      createdAt: o.createdAt.toISOString(),
      late: isLate({ status: o.status, payments: payments.filter((p) => p.status === "PAID") }),
      payment: payments[0] ?? null,
      sellers: subOrders.map((s) => s.seller.displayName),
      bookedFor: subOrders.flatMap((s) => s.lines.flatMap((l) => (l.booking ? [bookingDay(l.booking.startAt, l.booking.timezone)] : [])))[0] ?? null,
      holds: subOrders.reduce((n, s) => n + s._count.holds, 0),
    })),
  };
}

/** Read-only. `owedCents` is what the seller is still owed, or owes us when it's below zero. The delivery address isn't in it: only the seller needs that, and gets it with their part of the order. */
export async function loadAdminOrder(orderId: string) {
  const o = await db.marketOrder.findUnique({
    where: { id: orderId },
    include: {
      buyer: { select: { name: true, email: true } },
      payments: { orderBy: [{ attempt: "asc" }, { id: "asc" }] },
      refunds: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true, status: true, amountCents: true, reason: true, failure: true, processingWaived: true, waiverReason: true, waivedCents: true, stripeRefundId: true, settledAt: true, createdAt: true, nonce: true,
          reversals: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, status: true, amountCents: true, failure: true } },
        },
      },
      chargebacks: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, stripeStatus: true, evidenceSubmittedAt: true, amountCents: true, reason: true } },
      notifications: { where: { sentAt: null }, orderBy: { id: "asc" }, select: { id: true, kind: true, attempts: true } },
      subOrders: {
        orderBy: { id: "asc" },
        include: {
          seller: { select: { displayName: true } }, lines: { orderBy: { id: "asc" }, include: { booking: { select: { id: true, status: true, startAt: true, timezone: true, priceCents: true, depositCents: true, balanceCents: true, balanceDueAt: true, autoReleaseAt: true, confirmedByBuyerAt: true } } } }, holds: { orderBy: [{ placedAt: "asc" }, { id: "asc" }] }, reserve: true,
          transfers: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, status: true, amountCents: true, reversedCents: true, usesSourceCharge: true, stripeTransferId: true, failure: true, createdAt: true, sentAt: true } },
        },
      },
    },
  });
  if (!o) return null;
  const owed = await db.marketLedgerEntry.groupBy({ by: ["subOrderId"], where: { orderId, account: "SELLER_PAYABLE" }, _sum: { amountCents: true } });
  const journals = await db.marketLedgerEntry.findMany({ where: { orderId }, distinct: ["journalId"], orderBy: { journalId: "asc" }, select: { journalId: true } });
  const { shippingAddress: _address, ...order } = o;
  // Before the deposit is paid there's nothing to count yet, so it shows what will be.
  const collected = collectedCents(o.payments) || (o.payments[0]?.amountCents ?? 0);
  return {
    ...order,
    refunds: o.refunds.map(({ nonce, ...r }) => ({ ...r, canceledBy: !nonce.startsWith("cancel:") ? null : o.subOrders.some((s) => s.lines.some((l) => l.booking?.status === "CANCELED_BY_BUYER")) ? ("buyer" as const) : ("seller" as const) })),
    refundedCents: o.payments.reduce((n, p) => n + p.refundedCents, 0),
    late: isLate({ status: o.status, payments: o.payments.filter((p) => p.status === "PAID") }),
    journals: journals.map((j) => j.journalId),
    subOrders: o.subOrders.map((saved) => {
      const booking = saved.lines[0]?.booking ?? null;
      // For a booking, the amounts are for what was paid so far. The full price is in the booking.
      const { lines, shippingProfileSnapshot: _snapshot, ...s } = booking ? collectedPart(saved, collected) : saved;
      const rows = lines.map(({ termsSnapshot, booking: _booking, ...l }) => ({ ...l, leftCents: lineLeft({ ...l, termsSnapshot }), netCents: lineNetCents({ ...l, termsSnapshot }) }));
      return { ...s, booking, lines: rows, shippingLeftCents: shippingLeft({ ...s, lines }), owedCents: 0 - (owed.find((x) => x.subOrderId === s.id)?._sum.amountCents ?? 0), shippingNetCents: s.sellerNetCents - rows.reduce((n, l) => n + l.netCents, 0) };
    }),
  };
}

export type AdminOrder = NonNullable<Awaited<ReturnType<typeof loadAdminOrder>>>;
export type AdminOrders = Awaited<ReturnType<typeof loadAdminOrders>>;
