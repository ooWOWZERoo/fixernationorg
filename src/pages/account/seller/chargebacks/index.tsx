import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SimulatedBadge, When, fmtCents } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerQuietBtn, sellerUrl, withSeller } from "@/components/market/seller-ui";
import { pageParam } from "@/lib/market/case-api";
import { reasonText, sellerChargebackPath, sellerChargebackStatusText } from "@/lib/market/chargeback-text";
import { loadSellerChargebacks, type SellerChargebacks } from "@/lib/market/chargeback-views";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  name: string;
  isTest: boolean;
  view: "open" | "all";
  page: number;
  list: SellerChargebacks;
}

const tabCls = (on: boolean) =>
  `rounded-lg border px-3 py-2 text-sm font-semibold no-underline ${on ? "border-navy bg-navy text-white hover:text-white" : "border-navy/20 bg-white text-navy hover:border-navy/40"}`;

const SellerChargebacksPage: NextPageWithLayout<Props> = ({ sellerId, name, isTest, view, page, list }) => {
  const href = (v: Props["view"], p = 1) => sellerUrl("/account/seller/chargebacks", sellerId, { view: v, ...(p > 1 ? { page: String(p) } : {}) });
  return (
    <SellerShell title="Bank disputes" tab="Bank disputes" isTest={isTest}>
      <p className="mt-2 text-sm text-ink-soft">Payments to {name} that a buyer questioned with their bank. We answer the bank for you, and what you know about the order helps.</p>
      <nav aria-label="Which disputes" className="mt-5 flex flex-wrap gap-2">
        <Link href={href("open")} className={tabCls(view === "open")} aria-current={view === "open" ? "page" : undefined}>Open ({list.openCount})</Link>
        <Link href={href("all")} className={tabCls(view === "all")} aria-current={view === "all" ? "page" : undefined}>All disputes</Link>
      </nav>
      {list.chargebacks.length === 0 ? (
        <div className={`${sellerCard} mt-5`} data-testid="no-chargebacks">
          <p className="font-bold text-navy">{view === "open" ? "No open disputes" : "No disputes yet"}</p>
          <p className="mt-1 text-sm text-ink-soft">If a buyer disputes a payment with their bank, it will show up here and we&apos;ll email the shop&apos;s owner.</p>
        </div>
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Bank disputes">
          {list.chargebacks.map((c) => {
            const status = sellerChargebackStatusText(c);
            return (
              <li key={c.id} className={sellerCard} data-testid="seller-chargeback">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-2"><StatusChip tone={status.tone}>{status.text}</StatusChip>{c.simulated && <SimulatedBadge />}</p>
                  <p className="text-sm text-ink-soft">Opened <When value={c.createdAt} /></p>
                </div>
                <h2 className="mt-3 font-bold text-navy">{reasonText(c.reason)}</h2>
                <p className="mt-1 text-sm text-ink-soft">{c.items}. {c.amountCents === null ? "We're still working out how much of it is about your part of the order." : fmtCents(c.amountCents) + " disputed."}</p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-ink">{c.canAnswer && <>Tell us by <When value={c.sellerDueAt} time /></>}</p>
                  <Link href={withSeller(sellerChargebackPath(c.id), sellerId)} className={sellerQuietBtn}>Open</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {list.pages > 1 && (
        <nav aria-label="Pages" className="mt-5 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(view, page - 1)} className="font-semibold text-navy underline underline-offset-2">Newer disputes</Link>}
          <span className="text-ink-soft">Page {page} of {list.pages}</span>
          {page < list.pages && <Link href={href(view, page + 1)} className="font-semibold text-navy underline underline-offset-2">Older disputes</Link>}
        </nav>
      )}
    </SellerShell>
  );
};

SellerChargebacksPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// These are about orders that already happened, so the marketplace switch isn't looked at.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  const view = ctx.query.view === "all" ? "all" : "open";
  const page = pageParam(ctx.query.page);
  return { props: { sellerId: seller.id, name: seller.displayName, isTest: seller.isTest, view, page, list: await loadSellerChargebacks(seller.id, view, page) } };
};

export default SellerChargebacksPage;
