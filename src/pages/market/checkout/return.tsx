import Head from "next/head";
import Link from "next/link";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { SimulatedBadge } from "@/components/admin/market/ui";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { cartCard } from "@/components/market/QuoteSummary";
import { FOCUS, SECTION } from "@/components/market/Storefront";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { formatCents } from "@/lib/market/terms-form";
import type { NextPageWithLayout } from "@/types/next";

// Placeholder. SP-M3b replaces this with the page that confirms the payment and shows the order.
interface Props {
  orderId: string;
  simulated: boolean;
  totalCents: number;
}

const CheckoutReturnPage: NextPageWithLayout<Props> = ({ orderId, simulated, totalCents }) => (
  <div className={SECTION + " py-10"}>
    <Head>
      <title>Your order | Fixer Market</title>
      <meta name="robots" content="noindex,nofollow" />
    </Head>
    <div className={cartCard + " mx-auto max-w-3xl"}>
      {simulated && <SimulatedBadge />}
      <h1 className="mt-2 font-display text-3xl text-navy">{simulated ? "Payment simulation arrives in the next sprint" : "We can't confirm payments here yet"}</h1>
      <p className="mt-3 text-ink">
        {simulated
          ? "Your test order was saved and its items are on hold. There's no pretend payment to make yet, so the order stays unpaid and the hold ends by itself."
          : "Your order was saved. If you paid, Stripe has your payment, but this site can't mark the order as paid until the next part of checkout is built. Please don't pay again."}
      </p>
      <dl className="mt-5 grid gap-2 text-ink sm:grid-cols-[10rem_1fr]">
        <dt className="font-bold text-navy">Order</dt>
        <dd className="break-all">{orderId}</dd>
        <dt className="font-bold text-navy">Total before tax</dt>
        <dd className="tabular-nums">{formatCents(totalCents)}</dd>
      </dl>
      <Link href="/market" className={"mt-6 inline-block font-bold text-navy underline underline-offset-2 " + FOCUS}>Back to Fixer Market</Link>
    </div>
  </div>
);

CheckoutReturnPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Works with the marketplace off: someone may come back from Stripe after it was switched off.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const orderId = typeof ctx.query.order === "string" ? ctx.query.order.slice(0, 100) : "";
  if (!orderId) return { notFound: true };
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) {
    return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent("/market/checkout/return?order=" + encodeURIComponent(orderId)), permanent: false } };
  }
  const order = await db.marketOrder.findFirst({ where: { id: orderId, buyerId: session.user.id }, select: { id: true, simulated: true, totalCents: true } });
  if (!order) return { notFound: true };
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  return { props: { orderId: order.id, simulated: order.simulated, totalCents: order.totalCents } };
};

export default CheckoutReturnPage;
