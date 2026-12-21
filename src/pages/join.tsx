import { money } from "@/lib/book-cart-rules";
import { reserveCheckoutWindow, navigateCheckout } from "@/lib/checkout-window";
import { PublicPageHero } from "@/components/layout/PublicPageHero";
import { ProductGallery, type GalleryItem } from "@/components/ProductGallery";
import Head from "next/head";
import Link from "next/link";
import Image from "next/image";
import { useState, useRef } from "react";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { SiteLayout } from "@/components/layout/SiteLayout";
import type { NextPageWithLayout } from "@/types/next";

interface PriceData {
  id: string;
  interval: string;
  amount: number;
  currency: string;
  trialDays: number | null;
  stripePriceId: string | null;
}

interface ProductData {
  name: string;
  description: string | null;
  features: string[];
  imageUrl: string | null;
  media: GalleryItem[];
  prices: PriceData[];
}

interface Props {
  freeWithBook: ProductData | null;
  consumerMembership: ProductData | null;
  isSignedIn: boolean;
  hasActiveMembership: boolean;
}

const FAQS = [
  {
    q: "What's included in all memberships?",
    a: "Every member gets the FN community, daily Morning Boost emails, the Vetted Professional Network, Ask The Fixer, the blog, and the library.",
  },
  {
    q: "How does the free trial work?",
    a: "Available trial periods and the recurring price are shown with the selected plan and confirmed at secure checkout.",
  },
  {
    q: "I bought a book. How do I get my free membership?",
    a: "Open the book and scan the QR code on the inside cover. It activates a 90-day membership at no charge.",
  },
];

const JoinPage: NextPageWithLayout<Props> = ({ freeWithBook, consumerMembership, isSignedIn, hasActiveMembership }) => {
  const router = useRouter();
  const [billing, setBilling] = useState<"MONTHLY" | "ANNUAL">(consumerMembership?.prices.some(p=>p.interval==="MONTHLY")?"MONTHLY":"ANNUAL");
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutOpened,setCheckoutOpened]=useState(false);
  const checkoutWindow=useRef<Window|null>(null);
  // Seeded from a shareable affiliate/ambassador promo link (?promo=CODE),
  // but stays a normal controlled input the user can edit afterward.
  const [promoCode, setPromoCode] = useState(() =>
    typeof router.query.promo === "string" ? router.query.promo : ""
  );

  const monthlyPrice = consumerMembership?.prices.find((p) => p.interval === "MONTHLY");
  const annualPrice = consumerMembership?.prices.find((p) => p.interval === "ANNUAL");
  const selectedPrice = billing === "MONTHLY" ? monthlyPrice : annualPrice;

  const priceDisplay = selectedPrice ? money(selectedPrice.amount,selectedPrice.currency) : "—";
  const priceNote = billing === "MONTHLY" ? "/mo" : "/yr";
  const trialDays = selectedPrice?.trialDays ?? 0;
  const priceSub = selectedPrice ? (trialDays>0 ? trialDays+"-day free trial, then "+priceDisplay+priceNote+"." : priceDisplay+priceNote+", billed "+(billing==="MONTHLY"?"monthly.":"annually.")) : "This plan is currently unavailable.";
  const checkoutLabel = hasActiveMembership ? "Manage membership" : trialDays>0 ? "Start your "+trialDays+"-day free trial" : "Continue to secure checkout";
  async function startCheckout() {
    if(hasActiveMembership){window.location.href="/account/billing";return;}
    if(!selectedPrice)return;
    if(!isSignedIn){window.location.href="/signin?callbackUrl="+encodeURIComponent(router.asPath);return;}
    if(!selectedPrice.stripePriceId){setCheckoutError("This plan isn't available for purchase yet. Please check back soon or contact support.");return;}
    if(checkoutWindow.current&&!checkoutWindow.current.closed){checkoutWindow.current.focus();return;}
    const popup=reserveCheckoutWindow();checkoutWindow.current=popup;
    setCheckoutLoading(true);setCheckoutError(null);
    try{
      const res=await fetch("/api/checkout/create-session",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({priceId:selectedPrice.id,promoCode:promoCode.trim()||undefined})});
      const data=await res.json();
      if(!res.ok){
        popup?.close();
        if(res.status===401){window.location.href="/signin?callbackUrl="+encodeURIComponent(router.asPath);return;}
        if(res.status===409){window.location.href="/account/billing";return;}
        throw new Error(data.error??"Something went wrong");
      }
      navigateCheckout(popup,data.url);setCheckoutOpened(!!popup&&!popup.closed);
    }catch(err){popup?.close();setCheckoutError(err instanceof Error?err.message:"Something went wrong");}
    finally{setCheckoutLoading(false);}
  }

  return (
    <>
      <Head>
        <title>Join Fixer Nation — Membership Plans</title>
        <meta
          name="description"
          content="Explore current monthly and annual Fixer Nation membership options and discover what is included."
        />
      </Head>

      {/* Hero */}
      <PublicPageHero
        label="Membership"
        title="You Are the Fixer. Your journey starts here."
        description="The Health Club for Your Mind, Body &amp; Soul™. Build a positive daily habit, find a supportive community and discover tools for your personal growth. Begin your journey. Live the Fixer Life."
      />

      <section className="mx-auto grid max-w-6xl gap-4 px-4 pt-10 sm:px-6 lg:grid-cols-[1.35fr_1fr] lg:px-8">
        <article className="rounded-2xl bg-forest p-7 text-white sm:p-9"><p className="text-xs font-bold uppercase tracking-widest text-amber">Personal growth membership</p><h2 className="mt-3 font-display text-3xl font-normal text-white sm:text-4xl">Give your mind the same care you give your body.</h2><p className="mt-4 max-w-xl text-white/85">Start each day believing in yourself. Discover Issues &amp; Answers, practice mental fitness and find a supportive community.</p><a href="#membership-options" className="mt-6 inline-block rounded-lg bg-amber px-5 py-3 text-sm font-bold text-navy-dark no-underline">Explore membership options →</a></article>
        <article className="rounded-2xl border border-navy/10 bg-white p-7"><h2 className="font-display text-2xl font-normal text-navy">Living the Fixer Life™</h2><ul className="mt-4 space-y-3 text-sm text-ink-soft"><li><strong className="text-navy">Exercise your mind</strong> — Brain Builder and Morning Boost.</li><li><strong className="text-navy">Discover your answers</strong> — practical resources and guided growth.</li><li><strong className="text-navy">Grow together</strong> — Fixers Helping Fixers.</li><li><strong className="text-navy">Celebrate growth</strong> — your personal journey and daily habits.</li></ul></article>
      </section>
      {/* Pricing grid */}
      <section id="membership-options" className="scroll-mt-20 px-4 sm:px-6 py-10 sm:py-12 lg:py-14 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">

            {/* Free with Book card */}
            {freeWithBook && (
              <div className="relative rounded-2xl border-2 border-transparent bg-white p-8 shadow-[0_16px_34px_-22px_rgba(20,40,56,0.25)]">
                {freeWithBook.imageUrl && (
                  <div className="mb-5 flex h-36 items-center justify-center rounded-xl bg-cream-panel p-3">
                    <Image
                      src={freeWithBook.imageUrl}
                      alt=""
                      width={320}
                      height={144}
                      className="h-full w-auto max-w-full object-contain"
                    />
                  </div>
                )}

                {freeWithBook.media.length > 0 && (
                  <div className="-mt-2 mb-5">
                    <ProductGallery items={freeWithBook.media} name={freeWithBook.name} />
                  </div>
                )}

                <h3 className="text-lg font-extrabold text-navy">{freeWithBook.name}</h3>
                <p className="mt-2 text-sm text-ink-soft">{freeWithBook.description}</p>

                <div className="mt-5 flex items-end gap-1">
                  <span className="text-[42px] font-extrabold leading-none tracking-tight text-navy">$0</span>
                </div>

                <ul className="mt-6 space-y-3">
                  {freeWithBook.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-3 text-sm">
                      <span className="mt-0.5 font-extrabold text-amber">✓</span>
                      <span className={i === 0 && f.endsWith(":") ? "font-bold text-navy" : "text-ink"}>{f}</span>
                    </li>
                  ))}
                </ul>

                <Link
                  href="/books"
                  className="mt-8 flex w-full items-center justify-center rounded-[10px] border-2 border-navy px-6 py-3 text-sm font-bold text-navy no-underline transition-all hover:-translate-y-0.5 hover:bg-navy hover:text-white"
                >
                  Buy the Book
                </Link>
              </div>
            )}

            {/* Consumer Membership card with billing toggle */}
            {consumerMembership && (
              <div className="relative rounded-2xl border-2 border-amber bg-white p-8 shadow-[0_20px_45px_-18px_rgba(242,169,60,0.35)]">
                <span className="absolute -top-3.5 right-6 rounded-full bg-amber px-4 py-1.5 text-xs font-extrabold uppercase tracking-wide text-navy-dark shadow-[0_10px_20px_-8px_rgba(242,169,60,0.6)]">
                  Most popular
                </span>

                {consumerMembership.imageUrl && (
                  <div className="mb-5 flex h-36 items-center justify-center rounded-xl bg-cream-panel p-3">
                    <Image
                      src={consumerMembership.imageUrl}
                      alt=""
                      width={320}
                      height={144}
                      className="h-full w-auto max-w-full object-contain"
                    />
                  </div>
                )}

                {consumerMembership.media.length > 0 && (
                  <div className="-mt-2 mb-5">
                    <ProductGallery items={consumerMembership.media} name={consumerMembership.name} />
                  </div>
                )}

                <h3 className="text-lg font-extrabold text-navy">{consumerMembership.name}</h3>
                <p className="mt-2 min-h-[2.5rem] text-sm text-ink-soft">{priceSub}</p>

                {/* Billing toggle */}
                <div className="mt-4 flex rounded-lg bg-slate-100 p-1">
                  <button
                    disabled={!monthlyPrice}
                    onClick={() => setBilling("MONTHLY")}
                    className={[
                      "flex-1 rounded-md py-1.5 text-xs font-bold transition-colors",
                      billing === "MONTHLY"
                        ? "bg-white text-navy shadow-sm"
                        : "text-ink-soft hover:text-navy",
                    ].join(" ")}
                  >
                    Monthly
                  </button>
                  <button
                    disabled={!annualPrice}
                    onClick={() => setBilling("ANNUAL")}
                    className={[
                      "flex-1 rounded-md py-1.5 text-xs font-bold transition-colors",
                      billing === "ANNUAL"
                        ? "bg-white text-navy shadow-sm"
                        : "text-ink-soft hover:text-navy",
                    ].join(" ")}
                  >
                    Annual
                  </button>
                </div>

                <div className="mt-4 flex items-end gap-1">
                  <span className="text-[42px] font-extrabold leading-none tracking-tight text-navy">
                    {priceDisplay}
                  </span>
                  <span className="mb-1 text-sm font-semibold text-ink-soft">{priceNote}</span>
                </div>

                <ul className="mt-6 space-y-3">
                  {consumerMembership.features.map((f, i) => (
                    <li key={i} className="flex items-start gap-3 text-sm">
                      <span className="mt-0.5 font-extrabold text-amber">✓</span>
                      <span className={i === 0 && f.endsWith(":") ? "font-bold text-navy" : "text-ink"}>{f}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-6">
                  <label htmlFor="promoCode" className="block text-xs font-bold text-navy">
                    Promo code (optional)
                  </label>
                  <input
                    id="promoCode"
                    type="text"
                    value={promoCode}
                    onChange={(e) => setPromoCode(e.target.value)}
                    autoComplete="off"
                    placeholder="Got a code? Add it here"
                    className="mt-2 w-full rounded-[10px] border border-ink/15 bg-white px-3 py-2 text-sm text-ink placeholder:text-ink-soft/70 focus:border-amber focus:outline-none focus:ring-2 focus:ring-amber/30"
                  />
                  <p className="mt-1.5 text-xs text-ink-soft">
                    We'll take the discount off at checkout.
                  </p>
                </div>

                {checkoutError && (
                  <p className="mt-4 text-xs text-red-600">{checkoutError}</p>
                )}

                <button
                  onClick={startCheckout}
                  disabled={checkoutLoading || (!hasActiveMembership && !selectedPrice)}
                  className="mt-8 flex w-full items-center justify-center rounded-[10px] bg-amber px-6 py-3 text-sm font-bold text-navy-dark no-underline shadow-[0_12px_24px_-10px_rgba(242,169,60,0.65)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {checkoutLoading ? "Opening checkout…" : checkoutLabel}
                </button>
                {!hasActiveMembership&&<p className="mt-3 text-xs text-ink-soft">Stripe Checkout opens in a separate tab when supported, so you can return here at any time.</p>}
                {checkoutOpened&&<p role="status" className="mt-3 rounded-lg bg-cream-panel p-3 text-sm text-navy">Checkout opened in another tab. Return here or close it without paying to leave checkout.</p>}
                {router.query.checkout==="cancelled"&&<p role="status" className="mt-3 text-sm text-navy">Checkout was not completed.</p>}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="px-4 sm:px-6 pb-20 pt-4 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-2xl">
          <h2 className="mb-8 text-center text-3xl font-extrabold text-navy">Common questions</h2>
          <div className="space-y-4">
            {FAQS.map((item) => (
              <div
                key={item.q}
                className="rounded-2xl bg-white p-6 shadow-[0_10px_24px_-18px_rgba(20,40,56,0.25)]"
              >
                <h4 className="mb-2 text-[15px] font-bold text-ink">{item.q}</h4>
                <p className="text-sm leading-relaxed text-ink-soft">{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Band */}
      <section className="bg-navy px-4 sm:px-6 py-12 sm:py-16 lg:py-20 text-center lg:px-8 xl:px-10">
        <div className="mx-auto max-w-xl">
          <span
            className="eyebrow"
            style={{ background: "rgba(255,255,255,0.14)", color: "#F2D9AE" }}
          >
            Ready to start?
          </span>
          <h2 className="mt-4 text-3xl font-extrabold text-white">
            You don't have to make that journey alone.
          </h2>
          <p className="mt-3 text-base text-white/75">
            Surround yourself with people who want to grow. Give yourself a better place to spend your time online.
          </p>
          <button
            onClick={startCheckout}
            disabled={checkoutLoading || (!hasActiveMembership && !selectedPrice)}
            className="mt-7 inline-flex items-center justify-center rounded-[10px] bg-amber px-8 py-3.5 text-sm font-bold text-navy-dark no-underline shadow-[0_12px_24px_-10px_rgba(242,169,60,0.65)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark disabled:opacity-60"
          >
            {checkoutLoading ? "Opening checkout…" : checkoutLabel}
          </button>
        </div>
      </section>
    </>
  );
};

JoinPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);

  const existing = session?.user?.id ? await db.userMembership.findUnique({where:{userId:session.user.id},select:{status:true}}) : null;
  const memberships = await db.product.findMany({
    where: { type: "MEMBERSHIP", active: true },
    select: {
      slug: true,
      name: true,
      description: true,
      features: true,
      imageUrl: true,
      media: {
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: { id: true, kind: true, url: true },
      },
      prices: {
        where: { active: true },
        select: { id: true, interval: true, amount: true, currency: true, trialDays: true, stripePriceId: true },
      },
    },
    orderBy: { sortOrder: "asc" },
  });

  const freeWithBook = memberships.find((p) => p.slug === "free-with-book") ?? null;
  const consumerMembership = memberships.find((p) => p.slug === "consumer-membership") ?? null;

  return {
    props: {
      freeWithBook: freeWithBook ? JSON.parse(JSON.stringify(freeWithBook)) : null,
      consumerMembership: consumerMembership ? JSON.parse(JSON.stringify(consumerMembership)) : null,
      isSignedIn: !!session?.user?.id,
      hasActiveMembership: ["ACTIVE","TRIALING"].includes(existing?.status??""),
    },
  };
};

export default JoinPage;

