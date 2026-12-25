import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SimulatedBadge, When, fmtCents } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerQuietBtn, sellerUrl } from "@/components/market/seller-ui";
import { pageParam } from "@/lib/market/case-api";
import { KIND_TEXT, caseStatusText, sellerCasePath } from "@/lib/market/case-text";
import { loadSellerCases, type CasesView } from "@/lib/market/case-views";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  name: string;
  isTest: boolean;
  view: CasesView;
  page: number;
  list: Awaited<ReturnType<typeof loadSellerCases>>;
}

const tabCls = (on: boolean) =>
  `rounded-lg border px-3 py-2 text-sm font-semibold no-underline ${on ? "border-navy bg-navy text-white hover:text-white" : "border-navy/20 bg-white text-navy hover:border-navy/40"}`;

const SellerCasesPage: NextPageWithLayout<Props> = ({ sellerId, name, isTest, view, page, list }) => {
  const href = (v: CasesView, p = 1) => sellerUrl("/account/seller/cases", sellerId, { view: v, ...(p > 1 ? { page: String(p) } : {}) });
  return (
    <SellerShell title="Cases" tab="Cases" isTest={isTest}>
      <p className="mt-2 text-sm text-ink-soft">Returns and problems buyers have raised with {name}. If you don&apos;t answer in time, a case goes to our team.</p>
      <nav aria-label="Which cases" className="mt-5 flex flex-wrap gap-2">
        <Link href={href("open")} className={tabCls(view === "open")} aria-current={view === "open" ? "page" : undefined}>Open ({list.openCount})</Link>
        <Link href={href("all")} className={tabCls(view === "all")} aria-current={view === "all" ? "page" : undefined}>All cases</Link>
      </nav>
      {list.cases.length === 0 ? (
        <div className={`${sellerCard} mt-5`} data-testid="no-cases">
          <p className="font-bold text-navy">{view === "open" ? "No open cases" : "No cases yet"}</p>
          <p className="mt-1 text-sm text-ink-soft">If a buyer has a problem with an order, it will show up here and we&apos;ll email the shop&apos;s owner.</p>
        </div>
      ) : (
        <ul className="mt-5 space-y-3" aria-label="Cases">
          {list.cases.map((c) => {
            const status = caseStatusText("SELLER", c.status);
            return (
              <li key={c.id} className={sellerCard} data-testid="seller-case">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-2"><StatusChip tone={status.tone}>{status.text}</StatusChip>{c.simulated && <SimulatedBadge />}</p>
                  <p className="text-sm text-ink-soft">Opened <When value={c.createdAt} /></p>
                </div>
                <h2 className="mt-3 font-bold text-navy">{c.quantity} x {c.title}</h2>
                <p className="mt-1 text-sm text-ink-soft">{KIND_TEXT[c.kind].label}. {c.buyer} asked for {fmtCents(c.requestedCents)} before tax.</p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-ink">{c.sellerDueAt && <>Answer by <When value={c.sellerDueAt} time /></>}</p>
                  <Link href={sellerCasePath(c.id)} className={sellerQuietBtn}>{c.status === "OPEN" ? "Open and answer" : "Open"}</Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {list.pages > 1 && (
        <nav aria-label="Pages" className="mt-5 flex items-center gap-3 text-sm">
          {page > 1 && <Link href={href(view, page - 1)} className="font-semibold text-navy underline underline-offset-2">Newer cases</Link>}
          <span className="text-ink-soft">Page {page} of {list.pages}</span>
          {page < list.pages && <Link href={href(view, page + 1)} className="font-semibold text-navy underline underline-offset-2">Older cases</Link>}
        </nav>
      )}
    </SellerShell>
  );
};

SellerCasesPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  const view: CasesView = ctx.query.view === "all" ? "all" : "open";
  const page = pageParam(ctx.query.page);
  return { props: { sellerId: seller.id, name: seller.displayName, isTest: seller.isTest, view, page, list: await loadSellerCases(seller.id, view, page) } };
};

export default SellerCasesPage;
