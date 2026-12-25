import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { BuyerCaseActions, CaseMessages, CaseSummary } from "@/components/market/CaseParts";
import { authOptions } from "@/lib/auth";
import { loadCase, type CaseView } from "@/lib/market/case-views";
import { marketGate } from "@/lib/market/gate";
import { buyerOrderPath } from "@/lib/market/order-text";
import type { NextPageWithLayout } from "@/types/next";

const link = "font-semibold text-navy underline underline-offset-2";

const MarketCasePage: NextPageWithLayout<{ c: CaseView }> = ({ c }) => (
  <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
    <Head>
      <title>Your case | Fixer Market</title>
      <meta name="robots" content="noindex,nofollow" />
    </Head>
    <AccountNav />
    <p className="mt-6 flex flex-wrap gap-4 text-sm">
      <Link href="/account/market-cases" className={link}>All cases</Link>
      <Link href={buyerOrderPath(c.orderId)} className={link}>See the order</Link>
      {c.protection && <Link href="/market/protection" className={link}>Buyer protection</Link>}
    </p>
    <h1 className="mt-4 font-display text-3xl font-normal text-navy">Your case</h1>
    <CaseSummary c={c} side="BUYER" />
    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="lg:order-2"><BuyerCaseActions c={c} /></div>
      <CaseMessages c={c} side="BUYER" />
    </div>
  </section>
);

MarketCasePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<{ c: CaseView }> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 64) : "";
  const c = await loadCase(id, { side: "BUYER", userId: session.user.id });
  return c ? { props: { c } } : { notFound: true };
};

export default MarketCasePage;
