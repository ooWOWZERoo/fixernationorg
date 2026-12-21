import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAffiliateAccountSnapshot } from "@/lib/affiliate";
import { AccountNav } from "@/components/account/AccountNav";
import {
  AffiliateSnapshotSections,
  type PromoCodeData,
  type TerritoryAssignmentData,
  type TerritoryRequestData,
  type CommissionRuleData,
} from "@/components/account/AffiliateSnapshotSections";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  enrolled: boolean;
  promoCodes: PromoCodeData[];
  territoryAssignments: TerritoryAssignmentData[];
  territoryRequests: TerritoryRequestData[];
  commissionRules: CommissionRuleData[];
  siteUrl: string;
}

const AffiliateProfilePage: NextPageWithLayout<Props> = ({
  enrolled,
  promoCodes,
  territoryAssignments,
  territoryRequests,
  commissionRules,
  siteUrl,
}) => {
  const router=useRouter();
  const [copied,setCopied]=useState("");
  const view=router.query.view;
  if(view==="referrals" || view==="materials"){
    const materials=view==="materials";
    return <><Head><title>{materials?"Affiliate promotional materials":"Affiliate referrals"} — Fixer Nation</title></Head><section className="mx-auto max-w-6xl px-5 py-8 sm:px-8"><AccountNav/><p className="text-xs font-bold uppercase tracking-widest text-amber-dark">Affiliate workspace</p><h1 className="mt-2 font-display text-4xl font-normal text-navy">{materials?"Promotional materials":"Your referrals"}</h1><p className="mt-3 text-sm text-ink-soft">{materials?"Share your assigned Fixer Nation promotional codes and membership links.":"Review redemption activity for your own assigned promotional codes."}</p>
    {!materials&&<div className="mt-5 grid gap-4 sm:grid-cols-2"><article className="rounded-xl border border-navy/10 bg-white p-5"><p className="text-3xl font-bold text-navy">{promoCodes.reduce((sum,c)=>sum+c.usedCount,0)}</p><p className="mt-2 text-sm text-ink-soft">Recorded promo-code redemptions</p></article><Link href="/account/commissions" className="rounded-xl border border-navy/10 bg-white p-5 no-underline"><h2 className="font-display text-2xl font-normal text-navy">My earnings →</h2><p className="mt-2 text-sm text-ink-soft">View recorded commission activity.</p></Link></div>}
    <div className="mt-6 grid gap-4 sm:grid-cols-2">{promoCodes.length===0?<p className="rounded-xl border border-navy/10 bg-white p-5 text-sm text-ink-soft">No promotional codes have been assigned to your account yet. Contact the Fixer Nation team for assistance.</p>:promoCodes.map(pc=>{const url=siteUrl+"/join?promo="+encodeURIComponent(pc.code);return <article key={pc.id} className="min-w-0 rounded-xl border border-navy/10 bg-white p-5"><h2 className="font-display text-2xl font-normal text-navy">{pc.code}</h2><p className="mt-2 text-sm text-ink-soft">{pc.status} · {pc.usedCount} recorded redemptions</p>{materials&&pc.status==="ACTIVE"&&<><p className="mt-4 break-all rounded-lg bg-cream-panel p-3 text-sm text-navy">{url}</p><button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(url);setCopied(pc.id)}catch{setCopied("failed")}}} className="mt-3 rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark">{copied===pc.id?"Copied":"Copy membership link"}</button><span role="status" className="ml-2 text-xs text-ink-soft">{copied==="failed"?"Could not copy; select the link above.":""}</span></>}</article>})}</div>
    {materials&&<div className="mt-5 rounded-xl border border-navy/10 bg-white p-5"><h2 className="font-display text-2xl font-normal text-navy">Approved public resources</h2><p className="mt-2 text-sm text-ink-soft">Share the existing membership and partner information. Dedicated downloadable affiliate campaigns are not available in this workspace.</p><div className="mt-4 flex flex-wrap gap-3"><Link href="/join" className="rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">Membership</Link><Link href="/about" className="rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">Meet the Author</Link><Link href="/books" className="rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">Books</Link></div></div>}
    <Link href="/account/affiliate" className="mt-5 inline-block text-sm font-bold text-navy underline">Back to affiliate profile</Link></section></>;
  }
  return (
    <>
      <Head>
        <title>Affiliate Profile — Fixer Nation</title>
      </Head>
      <section className="px-4 sm:px-6 py-10 sm:py-12 lg:py-14 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          <AccountNav />

          <p className="mt-6 text-xs font-bold uppercase tracking-widest text-navy">Affiliate</p>
          <h1 className="mt-1 text-3xl font-display font-normal tracking-normal text-navy">Your affiliate profile</h1>
          <p className="mt-2 text-sm text-ink-soft">
            Help grow the Nation. Your promo code, assigned territory and commission rate, all in one place.
          </p>

          {!enrolled && (
            <div className="mt-8 rounded-2xl border border-navy/8 bg-white p-6">
              <p className="text-sm text-ink-soft">
                You're not enrolled as an affiliate yet. If you believe this is a mistake, reach out to the Fixer Nation team.
              </p>
            </div>
          )}

          {enrolled && (
            <AffiliateSnapshotSections
              promoCodes={promoCodes}
              territoryAssignments={territoryAssignments}
              territoryRequests={territoryRequests}
              commissionRules={commissionRules}
              siteUrl={siteUrl}
            />
          )}
        </div>
      </section>
    </>
  );
};

AffiliateProfilePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;
export default AffiliateProfilePage;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent("/account/affiliate")}`, permanent: false } };
  }

  if (session.user.role !== "AFFILIATE") {
    return { redirect: { destination: "/account", permanent: false } };
  }

  const snapshot = await getAffiliateAccountSnapshot(session.user.id);
  const siteUrl = process.env.NEXTAUTH_URL?.replace(/\/$/, "") ?? "https://fixernation.org";

  return {
    props: {
      enrolled: snapshot.assignment !== null,
      promoCodes: snapshot.promoCodes.map((pc) => ({
        id: pc.id,
        code: pc.code,
        status: pc.status,
        discountType: pc.discountType,
        discountValue: parseFloat(String(pc.discountValue)),
        usedCount: pc.usedCount,
        maxUses: pc.maxUses,
      })),
      territoryAssignments: snapshot.territoryAssignments.map((ta) => ({
        id: ta.id,
        status: ta.status,
        territory: {
          name: ta.territory.name,
          type: ta.territory.type,
          scope: ta.territory.scope,
          county: ta.territory.county,
          city: ta.territory.city,
          state: ta.territory.state,
          zip: ta.territory.zip,
          region: ta.territory.region,
          isExclusive: ta.territory.isExclusive,
        },
      })),
      territoryRequests: snapshot.territoryRequests.map((r) => ({
        id: r.id,
        requestType: r.requestType,
        requestedState: r.requestedState,
        requestedCounty: r.requestedCounty,
        status: r.status,
        existingAssignmentId: r.existingAssignmentId,
        adminNotes: r.adminNotes,
        createdAt: r.createdAt.toISOString(),
      })),
      commissionRules: snapshot.commissionRules.map((r) => ({
        id: r.id,
        name: r.name,
        rate: parseFloat(String(r.rate)),
        appliesTo: r.appliesTo,
        active: r.active,
      })),
      siteUrl,
    },
  };
};
