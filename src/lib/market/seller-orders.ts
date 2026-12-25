// What a seller sees of their orders. Every query starts from the seller, so another
// seller's order can't turn up here. The buyer's delivery address is read only for one
// part of one order, for someone on the team that sold it, and only once it's paid.
import type { GetServerSidePropsContext } from "next";
import { getServerSession } from "next-auth";
import type { Prisma, SellerStatus } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { SELLER_VISIBLE, TO_SHIP, addressLines, canCorrectTracking, carrierChoice, handlingState, type HandlingState, type SubStatus } from "./fulfilment-core";

export const SELLER_ORDERS_PER_PAGE = 20;
export type OrdersView = "todo" | "all";

const paid: Prisma.MarketSubOrderWhereInput = { order: { paidAt: { not: null } } };
const mine = (sellerId: string): Prisma.MarketSubOrderWhereInput => ({ sellerId, status: { in: SELLER_VISIBLE }, ...paid });

export interface SalesSummary {
  /** Paid orders that still need sending. */
  toShip: number;
  onTheWay: number;
  total: number;
}

export async function loadSalesSummary(sellerId: string): Promise<SalesSummary> {
  const [toShip, onTheWay, total] = await Promise.all([
    db.marketSubOrder.count({ where: { ...mine(sellerId), status: { in: TO_SHIP } } }),
    db.marketSubOrder.count({ where: { ...mine(sellerId), status: "SHIPPED" } }),
    db.marketSubOrder.count({ where: mine(sellerId) }),
  ]);
  return { toShip, onTheWay, total };
}

export async function loadSellerOrders(sellerId: string, view: OrdersView, page: number, now: Date = new Date()) {
  const where: Prisma.MarketSubOrderWhereInput = view === "todo" ? { ...mine(sellerId), status: { in: TO_SHIP } } : mine(sellerId);
  const [summary, total, rows] = await Promise.all([
    loadSalesSummary(sellerId),
    db.marketSubOrder.count({ where }),
    db.marketSubOrder.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * SELLER_ORDERS_PER_PAGE,
      take: SELLER_ORDERS_PER_PAGE,
      select: {
        id: true, status: true, itemsCents: true, handlingDays: true, shippedAt: true, order: { select: { paidAt: true, simulated: true } },
        lines: { orderBy: { id: "asc" }, select: { titleSnapshot: true, quantity: true } },
      },
    }),
  ]);
  return {
    summary,
    total,
    pages: Math.max(1, Math.ceil(total / SELLER_ORDERS_PER_PAGE)),
    orders: rows.map((o) => ({
      id: o.id,
      status: o.status as SubStatus,
      itemsCents: o.itemsCents,
      paidAt: o.order.paidAt?.toISOString() ?? null,
      simulated: o.order.simulated,
      shippedAt: o.shippedAt?.toISOString() ?? null,
      handling: handlingState({ status: o.status, paidAt: o.order.paidAt, handlingDays: o.handlingDays, now }),
      items: o.lines.map((l) => ({ title: l.titleSnapshot, quantity: l.quantity })),
    })),
  };
}
export type SellerOrders = Awaited<ReturnType<typeof loadSellerOrders>>;

/** One part of an order, for someone on the team that sold it. Null for anyone else, and for an order that wasn't paid. */
export async function loadSellerOrder(subOrderId: string, userId: string, now: Date = new Date()) {
  const o = await db.marketSubOrder.findFirst({
    where: { id: subOrderId, ...paid, seller: { members: { some: { userId } } } },
    select: {
      id: true, status: true, itemsCents: true, shippingCents: true, handlingDays: true, acceptedAt: true, shippedAt: true, carrier: true, trackingNumber: true,
      deliveredAt: true, deliveredBy: true, payoutEligibleAt: true,
      seller: { select: { id: true, displayName: true, status: true, isTest: true } },
      order: { select: { id: true, paidAt: true, simulated: true, shippingAddress: true } },
      lines: { orderBy: { id: "asc" }, select: { id: true, titleSnapshot: true, skuSnapshot: true, quantity: true, grossCents: true } },
    },
  });
  if (!o) return null;
  const status = o.status as SubStatus;
  const active: SellerStatus[] = ["ACTIVE", "SUSPENDED"];
  return {
    id: o.id,
    orderId: o.order.id,
    status,
    simulated: o.order.simulated,
    seller: o.seller,
    suspended: o.seller.status === "SUSPENDED",
    /** A closed or unfinished seller account can look but not change anything. */
    canAct: active.includes(o.seller.status),
    itemsCents: o.itemsCents,
    shippingCents: o.shippingCents,
    handlingDays: o.handlingDays,
    handling: handlingState({ status, paidAt: o.order.paidAt, handlingDays: o.handlingDays, now }),
    paidAt: o.order.paidAt?.toISOString() ?? null,
    acceptedAt: o.acceptedAt?.toISOString() ?? null,
    shippedAt: o.shippedAt?.toISOString() ?? null,
    deliveredAt: o.deliveredAt?.toISOString() ?? null,
    deliveredBy: o.deliveredBy,
    payoutEligibleAt: o.payoutEligibleAt?.toISOString() ?? null,
    carrier: o.carrier,
    trackingNumber: o.trackingNumber,
    saved: carrierChoice(o.carrier),
    canCorrect: canCorrectTracking(status),
    address: addressLines(o.order.shippingAddress),
    lines: o.lines,
  };
}
export type SellerOrder = NonNullable<Awaited<ReturnType<typeof loadSellerOrder>>>;

export type SellerOrderPageResult = { stop: { notFound: true } | { redirect: { destination: string; permanent: false } } } | { order: SellerOrder };

/** For the order page. No marketplace switch: sellers keep their orders when it's off. */
export async function loadSellerOrderPage(ctx: GetServerSidePropsContext): Promise<SellerOrderPageResult> {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return { stop: { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } } };
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 100) : "";
  const order = id ? await loadSellerOrder(id, userId) : null;
  return order ? { order } : { stop: { notFound: true } };
}

export type { HandlingState };
