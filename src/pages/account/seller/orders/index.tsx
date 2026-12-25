import Link from "next/link";
import type { GetServerSideProps } from "next";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerQuietBtn, withSeller } from "@/components/market/seller-ui";
import { marketGate } from "@/lib/market/gate";
import { HANDLING_TEXT, sellerPartStatusText } from "@/lib/market/order-text";
import { loadSalesSummary, loadSellerOrders, type OrdersView, type SellerOrders } from "@/lib/market/seller-orders";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  name: string;
  isTest: boolean;
  view: OrdersView;
  page: number;
  data: SellerOrders;
}

const tabCls = (on: boolean) =>
  `rounded-lg border px-3 py-2 text-sm font-semibold no-underline ${on ? "border-navy bg-navy text-white hover:text-white" : "border-navy/20 bg-white text-navy hover:border-navy/40"}`;

const SellerOrdersPage: NextPageWithLayout<Props> = ({ sellerId, name, isTest, view, page, data }) => {
  const { summary } = data;
  const href = (v: OrdersView, p = 1) => withSeller("/account/seller/orders", sellerId) + "&view=" + v + (p > 1 ? "&page=" + p : "");
  return (
    <SellerShell title="Orders" tab="Orders" isTest={isTest}>
      <p className="mt-2 text-sm text-ink-soft">Orders for {name}. Open one to see where it goes and to add tracking.</p>
      <nav aria-label="Which orders" className="mt-5 flex flex-wrap gap-2">
        <Link href={href("todo")} className={tabCls(view === "todo")} aria-current={view === "todo" ? "page" : undefined}>To ship ({summary.toShip})</Link>
        <Link href={href("all")} className={tabCls(view === "all")} aria-current={view === "all" ? "page" : undefined}>All orders ({summary.total})</Link>
      </nav>

      {data.orders.length === 0 ? (
        <div className={`${sellerCard} mt-5`} data-testid="no-orders">
          <p className="font-bold text-navy">{view === "todo" ? "Nothing to ship" : "No orders yet"}</p>
          <p className="mt-1 text-sm text-ink-soft">{view === "todo" ? "You're all caught up. New paid orders will show up here." : "Paid orders will show up here."}</p>
        </div>
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Orders">
          {data.orders.map((o) => {
            const status = sellerPartStatusText(o.status);
            const handling = o.handling === "due_soon" || o.handling === "late" ? HANDLING_TEXT[o.handling] : null;
            return (
              <li key={o.id} className={sellerCard} data-testid="seller-order">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-2">
                    <StatusChip tone={status.tone}>{status.text}</StatusChip>
                    {handling && <span data-testid="handling-chip"><StatusChip tone={handling.tone}>{handling.text}</StatusChip></span>}
                    {o.simulated && <SimulatedBadge />}
                  </p>
                  <p className="text-sm text-ink-soft">Paid <When value={o.paidAt} /></p>
                </div>
                <ul className="mt-3 text-ink">
                  {o.items.map((i, n) => <li key={n}>{i.quantity} x {i.title}</li>)}
                </ul>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm text-ink-soft">Items {fmtCents(o.itemsCents)}</p>
                  <Link href={"/account/seller/orders/" + encodeURIComponent(o.id)} className={sellerQuietBtn}>{o.status === "PAID" || o.status === "ACCEPTED" ? "Open and ship" : "Open"}</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {data.pages > 1 && (
        <nav aria-label="Pages" className="mt-5 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(view, page - 1)} className="font-semibold text-navy underline underline-offset-2">Newer orders</Link>}
          <span className="text-ink-soft">Page {page} of {data.pages}</span>
          {page < data.pages && <Link href={href(view, page + 1)} className="font-semibold text-navy underline underline-offset-2">Older orders</Link>}
        </nav>
      )}
    </SellerShell>
  );
};

SellerOrdersPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// Works with the marketplace off, as long as this seller has been paid for something.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  const summary = await loadSalesSummary(seller.id);
  if (summary.total === 0) {
    const gate = await marketGate(ctx);
    if (gate) return gate;
  }
  const asked = ctx.query.view;
  const view: OrdersView = asked === "all" ? "all" : asked === "todo" ? "todo" : summary.toShip > 0 || summary.total === 0 ? "todo" : "all";
  const wanted = typeof ctx.query.page === "string" && /^\d{1,4}$/.test(ctx.query.page) ? Number(ctx.query.page) : 1;
  const data = await loadSellerOrders(seller.id, view, Math.max(wanted, 1));
  return { props: JSON.parse(JSON.stringify({ sellerId: seller.id, name: seller.displayName, isTest: seller.isTest, view, page: Math.max(wanted, 1), data })) };
};

export default SellerOrdersPage;
