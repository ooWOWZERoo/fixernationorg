import { useState } from "react";
import { money } from "@/lib/book-cart-rules";
import Link from "next/link";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { AdminLayout } from "@/components/layout/AdminLayout";
import type { NextPageWithLayout } from "@/types/next";
import { InsightPanel, StatStrip } from "@/components/dashboard/parts";
import {
  bookOrderInsights,
  bookOrderMonthStats,
  bookOrderTiles,
  shippingBacklog,
  type BookOrderMonthStats,
} from "@/lib/insights/book-orders";
import { startOfMonth } from "@/lib/admin-stats";

interface OrderRow {
  id: string;
  bookName: string;
  format: string | null;
  currency: string;
  quantity: number;
  cartCheckoutId: string | null;
  buyerName: string | null;
  buyerEmail: string;
  status: string;
  source: string;
  amountPaid: number | null;
  shippingAddress: string | null;
  createdAt: string;
}

interface Props {
  orders: OrderRow[];
  monthStats: BookOrderMonthStats;
  loadedAt: string;
}

// BookOrder is a new model the local Prisma client doesn't know about yet
// (regenerates on the next Vercel build) — cast at the call site per
// project convention.
type BookOrderDb = {
  bookOrder: {
    findMany: (a: unknown) => Promise<Array<{
      id: string;
      quantity: number;
      cartCheckoutId: string|null;
      status: string;
      source: string;
      amountPaid: number | null;
      shippingAddressLine1: string | null;
      shippingCity: string | null;
      shippingState: string | null;
      shippingPostalCode: string | null;
      createdAt: Date;
      product: { name: string };
      price: { currency: string; bookFormat: { format: string } | null };
      user: { name: string | null; email: string };
    }>>;
  };
};

const STATUS_COLOR: Record<string, string> = {
  PENDING: "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300",
  PAID: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-300",
  SHIPPED: "bg-sky-100 text-sky-800 dark:bg-sky-900 dark:text-sky-300",
  DELIVERED: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-300",
  CANCELED: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
};

const AdminBookOrdersPage: NextPageWithLayout<Props> = ({ orders: initialOrders, monthStats, loadedAt }) => {
  const [orders, setOrders] = useState(initialOrders);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  async function markShipped(id: string) {
    setUpdatingId(id);
    try {
      const res = await fetch(`/api/admin/book-orders/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "SHIPPED" }),
      });
      if (res.ok) {
        setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, status: "SHIPPED" } : o)));
      } else {
        const d = await res.json().catch(() => ({}));
        alert(d.error ?? "Failed to update order.");
      }
    } finally {
      setUpdatingId(null);
    }
  }

  // "Awaiting shipment" is counted from the list on screen, so it drops as orders are marked shipped.
  const backlog = shippingBacklog(orders, new Date(loadedAt).getTime());

  return (
    <div>
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-display font-normal text-navy dark:text-sky-300">Book orders</h1>
          <p className="mt-1 text-sm text-ink-soft dark:text-slate-300">{orders.length} fulfillment lines</p>
        </div>
        <Link
          href="/admin/book-orders/grant"
          className="whitespace-nowrap text-sm font-semibold text-navy hover:underline dark:text-sky-300"
        >
          Grant a test order →
        </Link>
      </div>

      <StatStrip tiles={bookOrderTiles(monthStats, backlog)} />
      <InsightPanel insights={bookOrderInsights(backlog)} />

      <div id="book-orders-table" className="overflow-hidden rounded-2xl border border-navy/8 bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-navy/8 dark:border-slate-700">
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Book</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Buyer</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Status</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Amount</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Shipping</th>
                <th className="px-4 py-3 text-left text-xs font-bold uppercase tracking-wide text-ink-soft dark:text-slate-300">Created</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-b border-navy/5 last:border-0 hover:bg-cream-panel/50 dark:border-slate-700 dark:hover:bg-slate-700/50">
                  <td className="px-4 py-3 font-semibold text-navy dark:text-sky-300">
                    {o.bookName}
                    <div className="mt-1 text-xs font-normal text-ink-soft dark:text-slate-300">{o.format ? o.format+" · " : ""}Qty {o.quantity}{o.cartCheckoutId? " · Cart "+o.cartCheckoutId.slice(-8):""}</div>
                    {o.source === "ADMIN_GRANT" && (
                      <span className="ml-2 inline-flex items-center rounded-full bg-amber/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                        Test
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-ink dark:text-slate-100">
                    {o.buyerName ?? "—"}
                    <div className="text-xs text-ink-soft dark:text-slate-300">{o.buyerEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-bold ${STATUS_COLOR[o.status] ?? "bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300"}`}>
                      {o.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-ink-soft dark:text-slate-300">
                    {o.amountPaid !== null ? money(o.amountPaid,o.currency) : "—"}
                  </td>
                  <td className="px-4 py-3 text-ink-soft dark:text-slate-300">{o.shippingAddress ?? "—"}</td>
                  <td className="px-4 py-3 text-ink-soft dark:text-slate-300">
                    {new Date(o.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {o.status === "PAID" && (
                      <button
                        onClick={() => markShipped(o.id)}
                        disabled={updatingId === o.id}
                        className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-navy hover:text-white disabled:opacity-50 dark:border-slate-700 dark:text-sky-300"
                      >
                        {updatingId === o.id ? "Updating…" : "Mark shipped"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {orders.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-ink-soft dark:text-slate-300">
                    No book orders yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

AdminBookOrdersPage.getLayout = (page) => <AdminLayout>{page}</AdminLayout>;
export default AdminBookOrdersPage;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: "/", permanent: false } };
  }

  const bookOrderDb = db as never as BookOrderDb;
  const orders = await bookOrderDb.bookOrder.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      product: { select: { name: true } },
      price: { select: { currency:true, bookFormat:{select:{format:true}} } },
      user: { select: { name: true, email: true } },
    },
  });

  const rows = orders.map((o) => ({
    status: o.status,
    source: o.source,
    amountPaid: o.amountPaid,
    createdAt: o.createdAt.toISOString(),
  }));
  const monthStats = bookOrderMonthStats(rows, startOfMonth());

  return {
    props: {
      monthStats,
      loadedAt: new Date().toISOString(),
      orders: orders.map((o) => ({
        id: o.id,
        bookName: o.product.name,
        quantity:o.quantity,
        format:o.price.bookFormat?.format??null,
        currency:o.price.currency,
        cartCheckoutId:o.cartCheckoutId,
        buyerName: o.user.name,
        buyerEmail: o.user.email,
        status: o.status,
        source: o.source,
        amountPaid: o.amountPaid,
        shippingAddress: o.shippingAddressLine1
          ? [o.shippingAddressLine1, o.shippingCity, o.shippingState, o.shippingPostalCode].filter(Boolean).join(", ")
          : null,
        createdAt: o.createdAt.toISOString(),
      })),
    },
  };
};

