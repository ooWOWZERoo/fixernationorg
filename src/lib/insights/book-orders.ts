// Summary tiles and plain-language insights for /admin/book-orders.
//
// Money is stored in cents (BookOrder.amountPaid). Orders paid through Stripe
// count as purchases; BookOrder.source ADMIN_GRANT marks test orders where no
// payment was collected, so they are kept out of revenue and shipping counts.

import type { InsightData, StatTileData } from "@/components/dashboard/parts";
import { moneyCents, plural } from "@/lib/admin-stats";
import { agoLabel, oldestDays } from "./queue-common";

export interface BookOrderInput {
  status: string;
  source: string;
  amountPaid: number | null;
  createdAt: string;
}

const PAID_STATUSES = new Set(["PAID", "SHIPPED", "DELIVERED"]);

export interface BookOrderMonthStats {
  revenueCents: number;
  ordersThisMonth: number;
  purchasedThisMonth: number;
  grantedThisMonth: number;
  purchasedTotal: number;
  grantedTotal: number;
}

export const EMPTY_BOOK_ORDER_STATS: BookOrderMonthStats = {
  revenueCents: 0,
  ordersThisMonth: 0,
  purchasedThisMonth: 0,
  grantedThisMonth: 0,
  purchasedTotal: 0,
  grantedTotal: 0,
};

/** Numbers that do not change when an order is marked shipped. Computed on the server. */
export function bookOrderMonthStats(orders: BookOrderInput[], monthStart: Date): BookOrderMonthStats {
  const stats = { ...EMPTY_BOOK_ORDER_STATS };
  const startMs = monthStart.getTime();
  for (const o of orders) {
    if (!PAID_STATUSES.has(o.status)) continue;
    const isGrant = o.source === "ADMIN_GRANT";
    const inMonth = new Date(o.createdAt).getTime() >= startMs;
    if (isGrant) {
      stats.grantedTotal += 1;
      if (inMonth) {
        stats.grantedThisMonth += 1;
        stats.ordersThisMonth += 1;
      }
    } else {
      stats.purchasedTotal += 1;
      if (inMonth) {
        stats.purchasedThisMonth += 1;
        stats.ordersThisMonth += 1;
        stats.revenueCents += o.amountPaid ?? 0;
      }
    }
  }
  return stats;
}

export interface ShippingBacklog {
  awaiting: number;
  oldestDays: number | null;
}

/** Paid orders that have not shipped. Computed in the browser so it follows "Mark shipped". */
export function shippingBacklog(orders: BookOrderInput[], now: number): ShippingBacklog {
  const waiting = orders.filter((o) => o.status === "PAID" && o.source !== "ADMIN_GRANT");
  return {
    awaiting: waiting.length,
    oldestDays: oldestDays(
      waiting.map((o) => o.createdAt),
      now
    ),
  };
}

export function bookOrderTiles(stats: BookOrderMonthStats, backlog: ShippingBacklog): StatTileData[] {
  return [
    {
      label: "Awaiting shipment",
      value: backlog.awaiting,
      hint: backlog.awaiting > 0 ? "Paid, not shipped yet" : "Nothing to ship",
      tone: backlog.awaiting > 0 ? "action" : undefined,
    },
    {
      label: "Revenue this month",
      value: moneyCents(stats.revenueCents),
      hint: "Purchases only, test orders left out",
    },
    {
      label: "Orders this month",
      value: stats.ordersThisMonth,
      hint: `${plural(stats.purchasedThisMonth, "purchased", "purchased")}, ${stats.grantedThisMonth} granted`,
    },
    {
      label: "Purchased in total",
      value: stats.purchasedTotal,
      hint: `${plural(stats.grantedTotal, "admin-granted test order")}`,
    },
  ];
}

export function bookOrderInsights(backlog: ShippingBacklog): InsightData[] {
  if (backlog.awaiting <= 0) return [];
  const oldest = backlog.oldestDays !== null ? ` The oldest was placed ${agoLabel(backlog.oldestDays)}.` : "";
  return [
    {
      id: "paid-not-shipped",
      tone: "action",
      text: `${plural(backlog.awaiting, "paid order has", "paid orders have")} not shipped yet.${oldest}`,
      href: "#book-orders-table",
      linkLabel: "Go to the orders",
    },
  ];
}
