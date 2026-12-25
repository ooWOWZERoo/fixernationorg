import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, StartConnectButton, sellerCard, withSeller } from "@/components/market/seller-ui";
import { isSimulatedGateway } from "@/lib/market/connect";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  isTest: boolean;
  canStart: boolean;
  simulated: boolean;
}

const ConnectRefreshPage: NextPageWithLayout<Props> = ({ isTest, sellerId, canStart, simulated }) => (
  <SellerShell title="That Stripe link expired" tab="Stripe setup" isTest={isTest}>
    <div className={`${sellerCard} mx-auto mt-6 max-w-3xl`}>
      <p className="text-sm text-ink">Stripe links only work once and don&apos;t last long. {canStart ? "Get a new one and carry on." : "Only the owner of an open shop can get a new one."}</p>
      {canStart && <div className="mt-4"><StartConnectButton sellerId={sellerId} simulated={simulated} label="Continue on Stripe" /></div>}
      <Link href={withSeller("/account/seller", sellerId)} className="mt-5 inline-block text-sm font-semibold text-navy underline">Go to seller home</Link>
    </div>
  </SellerShell>
);

ConnectRefreshPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Stripe sends people here when a link is stale. A new link needs a click, so opening this address changes nothing.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const open = r.seller.status === "DRAFT" || r.seller.status === "ACTIVE";
  return { props: { isTest: r.seller.isTest, sellerId: r.seller.id, canStart: open && r.role === "OWNER", simulated: await isSimulatedGateway() } };
};

export default ConnectRefreshPage;
