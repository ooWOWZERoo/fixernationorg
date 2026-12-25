import Link from "next/link";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { FormMessage } from "@/components/dashboard/parts";
import { ConnectChip, SellerShell, sellerCard, sellerPrimaryBtn, withSeller } from "@/components/market/seller-ui";
import { getClientIp } from "@/lib/audit";
import { refreshConnect, reportConnectProblem } from "@/lib/market/connect";
import { connectView, type ConnectView } from "@/lib/market/onboarding";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import { checkRateLimit } from "@/lib/rate-limit";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  isTest: boolean;
  sellerId: string;
  connect: ConnectView;
  problem: string | null;
}

const TEXT: Record<ConnectView["state"], string> = {
  not_started: "Stripe setup hasn't been started for this shop.",
  details_needed: "Stripe still needs a few things from you. You can pick up where you left off from your seller home.",
  in_review: "Stripe has your details and is checking them. That can take a while, so check back later.",
  ready: "Stripe has what it needs, and payouts are ready.",
};

const ConnectReturnPage: NextPageWithLayout<Props> = ({ isTest, sellerId, connect, problem }) => (
  <SellerShell title={problem ? "We couldn't check with Stripe" : "Back from Stripe"} tab="Stripe setup" isTest={isTest}>
    <div className={`${sellerCard} mx-auto mt-6 max-w-3xl`}>
      <ConnectChip state={connect.state} simulated={connect.simulated} />
      {problem ? (
        <>
          <FormMessage ok={false}>{problem}</FormMessage>
          <p className="mt-2 text-sm text-ink-soft">The status above is the last one we saved. You can check again from your seller home.</p>
        </>
      ) : <p className="mt-3 text-sm text-ink">{TEXT[connect.state]}</p>}
      <Link href={withSeller("/account/seller", sellerId)} className={`mt-5 ${sellerPrimaryBtn}`}>Go to seller home</Link>
    </div>
  </SellerShell>
);

ConnectReturnPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Stripe sends people here whether or not they finished, so ask it what happened.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  let seller = r.seller;
  let problem: string | null = null;
  if (seller.status === "DRAFT" || seller.status === "ACTIVE") {
    const rl = await checkRateLimit("mkt-connect-status:" + r.userId, 20, 60 * 1000);
    if (!rl.allowed) problem = "You've checked a lot just now. Wait a minute and try again.";
    else {
      try {
        seller = await refreshConnect(seller, { actor: { id: r.userId, email: r.email }, ip: getClientIp(ctx.req) });
      } catch (err) {
        problem = reportConnectProblem("Connect return", err).message;
      }
    }
  }
  return { props: { isTest: seller.isTest, sellerId: seller.id, connect: connectView(seller), problem } };
};

export default ConnectReturnPage;
