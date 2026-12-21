import Head from "next/head";
import { useRouter } from "next/router";
import Link from "next/link";
import { AccountNav } from "@/components/account/AccountNav";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { getAffiliateAccountSnapshot } from "@/lib/affiliate";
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
  initial: {
    businessName: string | null;
    specialty: string | null;
    services: string | null;
    website: string | null;
    phone: string | null;
    serviceArea: string | null;
  };
  siteUrl: string;
  promoCodes: PromoCodeData[];
  territoryAssignments: TerritoryAssignmentData[];
  territoryRequests: TerritoryRequestData[];
  commissionRules: CommissionRuleData[];
}

const BusinessProfilePage: NextPageWithLayout<Props> = ({
  initial,
  siteUrl,
  promoCodes,
  territoryAssignments,
  territoryRequests,
  commissionRules,
}) => {
  const router=useRouter();
  const [businessName, setBusinessName] = useState(initial.businessName ?? "");
  const [specialty, setSpecialty] = useState(initial.specialty ?? "");
  const [services, setServices] = useState(initial.services ?? "");
  const [website, setWebsite] = useState(initial.website ?? "");
  const [phone, setPhone] = useState(initial.phone ?? "");
  const [serviceArea, setServiceArea] = useState(initial.serviceArea ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    const res = await fetch("/api/account/business", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ businessName, specialty, services, website, phone, serviceArea }),
    });
    const data = await res.json();
    setMsg(res.ok ? { ok: true, text: "Profile saved." } : { ok: false, text: data.error ?? "Something went wrong." });
    setSaving(false);
  }

  if(router.query.view==="directory") return <><Head><title>Directory presence — Fixer Nation</title></Head><section className="mx-auto max-w-6xl px-5 py-8 sm:px-8"><AccountNav/><p className="text-xs font-bold uppercase tracking-widest text-amber-dark">Service Provider workspace</p><h1 className="mt-2 font-display text-4xl font-normal text-navy">Directory presence</h1><p className="mt-3 text-sm text-ink-soft">Even Fixers Need Fixers. Review your saved business information and see how members can find providers.</p><div className="mt-6 grid items-start gap-4 md:grid-cols-2"><article className="rounded-2xl border border-navy/10 bg-white p-6"><p className="text-xs font-bold uppercase tracking-widest text-amber-dark">Saved profile information</p><h2 className="mt-3 font-display text-3xl font-normal text-navy">{initial.businessName || "Your business profile"}</h2><p className="mt-2 text-sm text-ink-soft">{initial.specialty || "No specialty entered"}</p><p className="mt-2 text-sm text-ink-soft">{initial.serviceArea || "No service area entered"}</p>{initial.services&&<p className="mt-4 whitespace-pre-wrap text-sm text-ink">{initial.services}</p>}<Link href="/account/business" className="mt-5 inline-block rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark no-underline">Edit business profile →</Link></article><article className="rounded-2xl border border-navy/10 bg-white p-6"><h2 className="font-display text-2xl font-normal text-navy">Find a provider</h2><p className="mt-3 text-sm text-ink-soft">Open the real public directory to confirm your listing. Visibility follows the existing provider approval and directory rules.</p><Link href="/providers" className="mt-4 inline-block rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">Open provider directory →</Link></article></div></section></>;
  return (
    <>
      <Head>
        <title>Business Profile — Fixer Nation</title>
      </Head>
      <section className="px-4 sm:px-6 py-10 sm:py-12 lg:py-14 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          <AccountNav />

          <p className="mt-6 text-xs font-bold uppercase tracking-widest text-amber-dark">
            Service Provider
          </p>
          <h1 className="mt-1 text-3xl font-display font-normal tracking-normal text-navy">
            Your business profile
          </h1>
          <p className="mt-2 text-sm text-ink-soft">
            Even Fixers Need Fixers. Keep your public provider listing up to date so members can discover your services.
          </p>

          <form onSubmit={handleSubmit} className="mt-8 space-y-5">
            <div className="rounded-2xl border border-navy/8 bg-white p-6 space-y-5">

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="businessName">
                  Business name
                </label>
                <p className="text-xs text-ink-soft mb-1.5">The name customers would search for.</p>
                <input
                  id="businessName"
                  type="text"
                  value={businessName}
                  onChange={(e) => setBusinessName(e.target.value)}
                  placeholder="e.g. Shaw Electrical Services"
                  maxLength={120}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="specialty">
                  Specialty
                </label>
                <p className="text-xs text-ink-soft mb-1.5">
                  One line. What you do. (e.g. Licensed Electrician, HVAC Contractor)
                </p>
                <input
                  id="specialty"
                  type="text"
                  value={specialty}
                  onChange={(e) => setSpecialty(e.target.value)}
                  placeholder="e.g. Licensed Electrician"
                  maxLength={100}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="services">
                  Services
                </label>
                <p className="text-xs text-ink-soft mb-1.5">
                  Describe what you offer. This shows up on your listing.
                </p>
                <textarea
                  id="services"
                  value={services}
                  onChange={(e) => setServices(e.target.value)}
                  placeholder="Panel upgrades, EV charger installation, residential rewiring..."
                  rows={4}
                  maxLength={1000}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none resize-none"
                />
              </div>

            </div>

            <div className="rounded-2xl border border-navy/8 bg-white p-6 space-y-5">

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="website">Website</label>
                <input
                  id="website"
                  type="url"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://example.com"
                  maxLength={255}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="phone">Phone</label>
                <p className="text-xs text-ink-soft mb-1.5">Shown on your public profile.</p>
                <input
                  id="phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="(555) 555-5555"
                  maxLength={30}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-semibold text-ink mb-1" htmlFor="serviceArea">Service area</label>
                <p className="text-xs text-ink-soft mb-1.5">Cities, counties, or region you serve.</p>
                <input
                  id="serviceArea"
                  type="text"
                  value={serviceArea}
                  onChange={(e) => setServiceArea(e.target.value)}
                  placeholder="e.g. Dallas-Fort Worth metro"
                  maxLength={150}
                  className="w-full rounded-xl border border-navy/12 px-4 py-2.5 text-sm text-ink placeholder-muted focus:border-navy/30 focus:outline-none"
                />
              </div>

            </div>

            {msg && (
              <p className={`text-sm font-medium ${msg.ok ? "text-green-600" : "text-red-600"}`}>
                {msg.text}
              </p>
            )}

            <button
              type="submit"
              disabled={saving}
              className="rounded-[10px] bg-navy px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-navy-dark disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save profile"}
            </button>
          </form>

          <AffiliateSnapshotSections
            promoCodes={promoCodes}
            territoryAssignments={territoryAssignments}
            territoryRequests={territoryRequests}
            commissionRules={commissionRules}
            siteUrl={siteUrl}
            showCommissionsLink={false}
          />
        </div>
      </section>
    </>
  );
};

BusinessProfilePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;
export default BusinessProfilePage;

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent("/account/business")}`, permanent: false } };
  }

  if (session.user.role !== "PROVIDER") {
    return { redirect: { destination: "/account", permanent: false } };
  }

  const profile = await db.providerProfile.findUnique({
    where: { userId: session.user.id },
    select: { businessName: true, specialty: true, services: true, website: true, phone: true, serviceArea: true },
  });

  const siteUrl = process.env.NEXTAUTH_URL?.replace(/\/$/, "") ?? "https://fixernation.org";
  const snapshot = await getAffiliateAccountSnapshot(session.user.id);

  return {
    props: {
      initial: {
        businessName: profile?.businessName ?? null,
        specialty: profile?.specialty ?? null,
        services: profile?.services ?? null,
        website: profile?.website ?? null,
        phone: profile?.phone ?? null,
        serviceArea: profile?.serviceArea ?? null,
      },
      siteUrl,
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
    },
  };
};
