import Head from "next/head";
import type { GetServerSideProps } from "next";
import { PolicyForm } from "@/components/admin/market/PolicyForm";
import { ErrorState, MarketFlagBanner, MarketHeader, SkeletonRows, useApi } from "@/components/admin/market/ui";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import type { PolicyState } from "@/lib/market/policy-core";
import type { NextPageWithLayout } from "@/types/next";

const PolicyPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const { state, reload } = useApi<{ policies: PolicyState[]; canEdit: boolean }>("/api/admin/market/policy");
  return (
    <div className="mx-auto max-w-3xl">
      <Head><title>Marketplace policy | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader
        current="/admin/market/policy"
        title="Policy"
        intro="The values the trust and protection features run on: holds, returns, buyer protection, cases, disputes, reviews, badges and scorecards. Each one starts empty, and the feature waiting on it stays off until it's set."
      />
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "loading" && <table className="w-full"><SkeletonRows rows={4} cols={3} /></table>}
      {state.status === "ready" && <PolicyForm initial={state.data.policies} canEdit={isSuper && state.data.canEdit} />}
    </div>
  );
};

PolicyPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default PolicyPage;
