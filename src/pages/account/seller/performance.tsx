import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ScorecardView } from "@/components/market/ScorecardView";
import { SellerShell, sellerCard } from "@/components/market/seller-ui";
import { loadSellerCard, type SellerCard } from "@/lib/market/scorecard";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  isTest: boolean;
  data: SellerCard;
}

const SellerPerformancePage: NextPageWithLayout<Props> = ({ isTest, data }) => (
  <SellerShell title="How your orders are going" tab="Performance" isTest={isTest}>
    <p className="mt-2 text-sm text-ink-soft">The last 90 days of orders for {data.name}. Only you and the Fixer Nation team can see this. Each number shows what it was counted out of, and the records behind it.</p>
    <div className={`${sellerCard} mt-5`}>
      <ScorecardView data={data} audience="seller" />
    </div>
  </SellerShell>
);

SellerPerformancePage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// About orders that already happened, so the marketplace switch isn't looked at. The seller comes from the signed-in
// membership: a seller id in the address that isn't one of the caller's teams is a 404, and the card is never read by that id.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const data = await loadSellerCard(r.seller.id);
  if (!data) return { notFound: true };
  return { props: { isTest: r.seller.isTest, data } };
};

export default SellerPerformancePage;
