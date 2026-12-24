import Head from "next/head";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { marketGate } from "@/lib/market/gate";
import type { NextPageWithLayout } from "@/types/next";

const MarketPage: NextPageWithLayout = () => (
  <section className="mx-auto w-full max-w-3xl px-4 py-16 sm:px-6">
    <Head><title>Fixer Market | Fixer Nation</title></Head>
    <h1 className="font-display text-4xl font-normal text-navy">Fixer Market is being set up</h1>
    <p className="mt-4 text-ink-soft">We&apos;re still getting things ready here. Check back soon.</p>
  </section>
);

MarketPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const gate = await marketGate(ctx);
  if (gate) return gate;
  return { props: {} };
};

export default MarketPage;
