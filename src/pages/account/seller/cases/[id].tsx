import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { CaseMessages, CaseSummary, SellerCaseActions } from "@/components/market/CaseParts";
import { SellerShell, withSeller } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { SELLER_PAYOUT_TEXT } from "@/lib/market/case-text";
import { loadCase, type CaseView } from "@/lib/market/case-views";
import { marketGate } from "@/lib/market/gate";
import { sellerOrderPath } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

const link = "font-semibold text-navy underline underline-offset-2";

const SellerCasePage: NextPageWithLayout<{ c: CaseView }> = ({ c }) => (
  <SellerShell title="Case" tab="Case" isTest={c.isTest}>
    <p className="mt-2 flex flex-wrap gap-4 text-sm">
      <Link href={withSeller("/account/seller/cases", c.sellerId)} className={link}>All cases</Link>
      <Link href={sellerOrderPath(c.subOrderId)} className={link}>See the order</Link>
    </p>
    <CaseSummary c={c} side="SELLER" />
    {c.resolution ? <p className="mt-4 text-sm text-ink-soft">This case no longer holds up your payout. The order page shows what you're owed.</p> : c.payout && <p className="mt-4 text-sm text-ink-soft" data-testid="case-payout">{SELLER_PAYOUT_TEXT[c.payout]}</p>}
    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_24rem]">
      <div className="lg:order-2"><SellerCaseActions c={c} /></div>
      <CaseMessages c={c} side="SELLER" />
    </div>
  </SellerShell>
);

SellerCasePage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// Another seller's case is a 404, and so is one this person opened themselves as a buyer.
export const getServerSideProps: GetServerSideProps<{ c: CaseView }> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 64) : "";
  const c = await loadCase(id, { side: "SELLER", userId: session.user.id });
  return c ? { props: { c } } : { notFound: true };
};

export default SellerCasePage;
