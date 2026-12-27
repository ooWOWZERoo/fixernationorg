import type { ReactNode } from "react";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard } from "@/components/market/seller-ui";
import { loadSellerFees, type SellerFees } from "@/lib/market/seller-fees";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  isTest: boolean;
  /** Written out on the server, on the seller's clock. */
  newUntil: string | null;
  fees: SellerFees;
}

const days = (n: number) => (n === 1 ? "1 day" : n + " days");
const h2 = "font-display text-2xl font-normal text-navy";
const NOT_SET = "We haven't set this yet.";

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-3 sm:grid-cols-[12rem_1fr] sm:gap-4">
      <dt className="text-sm font-bold text-navy">{term}</dt>
      <dd className="text-ink">{children}</dd>
    </div>
  );
}

const SellerFeesPage: NextPageWithLayout<Props> = ({ isTest, newUntil, fees: f }) => (
  <SellerShell title="Fees and payouts" tab="Fees and payouts" isTest={isTest}>
    <div className="mt-2 max-w-3xl space-y-6">
      <p className="text-sm text-ink-soft">This is what applies to an order placed today. Fees are saved with each order when it&apos;s placed, so a later change doesn&apos;t touch the orders you already have.</p>

      <section className={sellerCard} aria-labelledby="fees-title" data-testid="seller-fee">
        <h2 id="fees-title" className={h2}>What we take</h2>
        {f.takeRate && <p className="mt-2 font-display text-5xl tabular-nums text-navy">{f.takeRate}</p>}
        <dl className="mt-2 divide-y divide-navy/10">
          <Fact term="Our fee">{f.fee ? f.fee + ". Shipping isn't counted, and neither is sales tax." : NOT_SET}</Fact>
          {f.cardFeePaidBy && (
            <Fact term="Card fees">
              {f.cardFeePaidBy === "SELLER" ? "You pay Stripe's card fee. Stripe sets it and it comes out of your earnings, so each order shows the exact amount once Stripe tells us." : "We pay Stripe's card fee."}
            </Fact>
          )}
        </dl>
        {f.otherFees.length > 0 && (
          <div className="mt-3" data-testid="other-fees">
            <h3 className="font-bold text-navy">Listings with a different fee</h3>
            <ul className="mt-1 space-y-2 text-sm text-ink">
              {f.otherFees.map((o) => <li key={o.fee}><span className="font-semibold">{o.fee}:</span> {o.titles.slice(0, 10).join(", ")}{o.titles.length > 10 && " and " + (o.titles.length - 10) + " more"}</li>)}
            </ul>
          </div>
        )}
      </section>

      <section className={sellerCard} aria-labelledby="payouts-title" data-testid="seller-payouts">
        <h2 id="payouts-title" className={h2}>When you&apos;re paid</h2>
        <dl className="mt-2 divide-y divide-navy/10">
          <Fact term="Payout day">{f.payoutDay ? "Every " + f.payoutDay + " (UTC). An order goes out on the first one after its wait is over." : NOT_SET}</Fact>
          <Fact term="The wait">{f.waitDays === null ? NOT_SET : days(f.waitDays) + " after delivery."}</Fact>
          {f.serviceWaitDays !== null && <Fact term="Services">{days(f.serviceWaitDays)} after the job is done and paid for.</Fact>}
          {f.newSeller && (
            <Fact term="You're new here">
              That wait is longer than the usual {days(f.newSeller.usualDays)}{newUntil ? ". You'll get the usual wait for orders delivered from " + newUntil + " on." : " because you're a new seller."}
            </Fact>
          )}
          {f.reserve && (
            <Fact term="Your reserve">
              We keep back {f.reserve.rate} of what you earn on each order, not counting shipping, for {days(f.reserve.days)} after it can be paid out. It covers refunds and bank disputes, and you get what&apos;s left. This is for sellers on the New tier.
            </Fact>
          )}
          <Fact term="Holds">A return, a buyer&apos;s problem or a bank dispute can hold up the payout for that one order until it&apos;s settled. The order says so when it does.</Fact>
        </dl>
      </section>
    </div>
  </SellerShell>
);

SellerFeesPage.getLayout = (p) => <SiteLayout>{p}</SiteLayout>;

// Anyone on the seller's team can read it. The seller comes from the signed-in membership, so somebody else's id is a 404.
// Orders already placed keep paying out with the marketplace off, so the switch isn't looked at.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const fees = await loadSellerFees(r.seller);
  const until = fees.newSeller?.until;
  return {
    props: {
      isTest: r.seller.isTest, fees,
      newUntil: until ? new Intl.DateTimeFormat("en-US", { timeZone: r.seller.timezone, month: "long", day: "numeric", year: "numeric" }).format(new Date(until)) : null,
    },
  };
};

export default SellerFeesPage;
