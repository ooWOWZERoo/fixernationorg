import Head from "next/head";
import Link from "next/link";
import Image from "next/image";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { DailyPositivityBoost, type DailyPositivityBoostProps } from "@/components/home/DailyPositivityBoost";
import { getTodaysPositivityBoost } from "@/lib/positivityBoost";
import type { NextPageWithLayout } from "@/types/next";

const CHECK_CARDS = [
  {
    title: "Books",
    href: "/books",
    body: "Books and resources selected to feed your mind, with new titles added regularly. Chosen content, not random content.",
  },
  {
    title: "Blogs",
    href: "/blog",
    body: "Practical perspective on mindset, well-being, and getting unstuck — written for people who want to grow.",
  },
  {
    title: "Community",
    href: "/network",
    body: "A private community built around growth, encouragement, and people who believe their time online should mean something.",
  },
  {
    title: "Morning Boost™",
    href: "/morning-boost",
    body: "Instead of letting your phone decide what gets your attention first thing in the morning, you decide. Start the day with something that actually helps you think.",
  },
  {
    title: "Find a Provider",
    href: "/providers",
    body: "A trusted directory of vetted service providers for when you need real, qualified help.",
  },
  {
    title: "Ask The Fixer",
    href: "/ask-the-fixer",
    body: "Direct access when you need help thinking through what you're facing.",
  },
];

const BENEFITS = [
  {
    title: "Greater sense of clarity",
    body: "Members describe feeling less overwhelmed once the Morning Boost becomes a daily habit.",
    accent: "bg-navy",
  },
  {
    title: "Stronger support system",
    body: "The Community and Vetted Pro Network give members somewhere real to turn.",
    accent: "bg-amber",
  },
  {
    title: "More confident decisions",
    body: "Better thinking leads to better choices. Members use FN's daily content to work through decisions before making them.",
    accent: "bg-coral",
  },
];

interface Props {
  positivityBoost: DailyPositivityBoostProps;
}

const HomePage: NextPageWithLayout<Props> = ({ positivityBoost }) => {
  const [subFirstName, setSubFirstName] = useState("");
  const [subEmail, setSubEmail] = useState("");
  const [subState, setSubState] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [subError, setSubError] = useState("");

  async function handleSubscribe(e: React.FormEvent) {
    e.preventDefault();
    setSubState("submitting");
    setSubError("");
    try {
      const res = await fetch("/api/public/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: subEmail, firstName: subFirstName || undefined }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setSubError(data.error ?? "That didn't go through. Double-check your email and try again.");
        setSubState("error");
      } else {
        setSubState("done");
      }
    } catch {
      setSubError("That didn't go through. Double-check your email and try again.");
      setSubState("error");
    }
  }

  return (
    <>
      <Head>
        <title>Fixer Nation — The Health Club for Your Mind, Body &amp; Soul™</title>
        <meta
          name="description"
          content="Fixer Nation is a first-of-its-kind online health club and positive community built to strengthen your mindset, improve your well-being, and give your time online a real purpose."
        />
      </Head>

      {/* 1. Hero */}
      <section
        className="overflow-hidden px-6 pb-16 pt-20 lg:px-8"
        style={{ background: "radial-gradient(ellipse at 12% 60%, rgba(242,169,60,0.13) 0%, transparent 48%), radial-gradient(ellipse at 88% 20%, rgba(140,158,164,0.11) 0%, transparent 44%), #FAF9F6" }}
      >
        <div className="mx-auto grid max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem] grid-cols-1 items-center gap-14 lg:grid-cols-[1.05fr_0.95fr]">
          <div>
            <span className="eyebrow">Positivity · Health · Wellness</span>
            <h1 className="mt-4 font-display text-5xl font-normal leading-[1.1] tracking-tight text-navy lg:text-[68px]">
              The Health Club for Your Mind, Body &amp; Soul™
            </h1>
            <p className="mt-5 max-w-[520px] text-lg leading-relaxed text-ink-soft">
              What if the time you spend online actually helped you become better? Fixer Nation is a first-of-its-kind online health club and positive community built to strengthen your mindset, improve your well-being, and give your time online a real purpose.
            </p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link
                href="/join"
                className="inline-flex items-center justify-center rounded-lg bg-amber px-6 py-3.5 text-sm font-bold text-navy-dark no-underline shadow-[0_8px_24px_-6px_rgba(242,169,60,0.55)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark"
              >
                Join Fixer Nation
              </Link>
              <Link
                href="/ask-the-fixer"
                className="inline-flex items-center justify-center rounded-lg border-2 border-navy px-6 py-3.5 text-sm font-bold text-navy no-underline transition-all hover:bg-navy hover:text-white"
              >
                Ask The Fixer
              </Link>
            </div>
          </div>

          <div className="overflow-hidden rounded-xl shadow-[0_4px_32px_-4px_rgba(31,58,84,0.12)]">
            <Image
              src="/images/hero-wellness.jpg"
              alt="Morning calm — positivity, health, and wellness"
              width={1200}
              height={900}
              className="w-full object-cover"
              priority
            />
          </div>
        </div>
      </section>

      {/* 1.5 Daily Positivity Boost */}
      <section className="px-4 sm:px-6 py-10 sm:py-14 lg:py-16 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem]">
          <DailyPositivityBoost {...positivityBoost} />
        </div>
      </section>

      {/* 2. Social media contrast */}
      <section className="px-4 sm:px-6 py-14 sm:py-20 lg:py-24 lg:px-8 xl:px-10">
        <div className="mx-auto grid max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem] grid-cols-1 items-center gap-12 lg:grid-cols-2">
          <div className="overflow-hidden rounded-xl shadow-[0_4px_32px_-4px_rgba(31,58,84,0.10)]">
            <Image
              src="/images/community.jpg"
              alt="People helping each other reach the top — Fixer Nation community"
              width={1586}
              height={992}
              className="w-full object-cover"
            />
          </div>
          <div>
            <h2 className="font-display text-4xl font-normal leading-[1.15] text-navy lg:text-5xl">
              This is what your time online can become
            </h2>
            <p className="mt-4 text-base leading-relaxed text-ink-soft">
              Most platforms are designed to keep you scrolling. Fixer Nation is designed to help you grow. Open it and you're in a community where the people around you want to become better, and the content you consume is there to help you do the same.
            </p>
          </div>
        </div>
      </section>

      {/* 3. Anthony + philosophy */}
      <section className="bg-navy px-4 sm:px-6 py-12 sm:py-16 lg:py-20 lg:px-8 xl:px-10">
        <div className="mx-auto grid max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem] grid-cols-1 items-center gap-12 lg:grid-cols-2">
          <Image
            src="/images/anthony.png"
            alt="Anthony J. Placito"
            width={560}
            height={420}
            className="w-full rounded-xl object-cover shadow-[0_8px_40px_-8px_rgba(0,0,0,0.35)]"
          />
          <div>
            <h2 className="font-display text-4xl font-normal leading-[1.15] text-white lg:text-5xl">
              Built on Anthony J. Placito's real-life frameworks
            </h2>
            <p className="mt-4 text-base leading-relaxed text-white/75">
              Every book, blog post, and Morning Boost email connects back to the same core idea: there are no problems in life, only issues and answers.
            </p>
            <Link
              href="/about"
              className="mt-7 inline-flex items-center justify-center rounded-lg bg-amber px-6 py-3 text-sm font-bold text-navy-dark no-underline shadow-[0_8px_24px_-6px_rgba(242,169,60,0.55)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark"
            >
              Meet Anthony
            </Link>
          </div>
        </div>
      </section>

      {/* 4. Benefits */}
      <section className="bg-cream-panel px-4 sm:px-6 py-16 sm:py-24 lg:py-28 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem]">
          <div className="mx-auto mb-12 max-w-xl text-center">
            <h2 className="text-3xl font-extrabold text-navy">
              What changes for members
            </h2>
            <p className="mt-3 text-sm text-ink-soft">
              Common themes from members who've built a daily habit with Fixer Nation.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            {BENEFITS.map((card) => (
              <div
                key={card.title}
                className="overflow-hidden rounded-xl bg-white p-7 shadow-[0_4px_32px_-4px_rgba(31,58,84,0.09)] transition-all hover:-translate-y-0.5 hover:shadow-[0_12px_40px_-6px_rgba(31,58,84,0.15)]"
              >
                <h3 className="mb-3 text-lg font-bold text-navy">{card.title}</h3>
                <p className="text-sm leading-relaxed text-ink-soft">{card.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 5. What's Inside */}
      <section className="px-4 sm:px-6 py-14 sm:py-20 lg:py-24 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem]">
          <div className="mx-auto mb-12 max-w-xl text-center">
            <h2 className="text-3xl font-extrabold text-navy">
              What you get with a Fixer Nation membership
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {CHECK_CARDS.map((card) => (
              <Link
                key={card.title}
                href={card.href}
                className="group rounded-xl bg-white p-6 shadow-[0_4px_32px_-4px_rgba(31,58,84,0.09)] no-underline transition-all hover:-translate-y-0.5 hover:shadow-[0_12px_40px_-6px_rgba(31,58,84,0.15)]"
              >
                <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-full bg-navy font-extrabold text-amber">
                  ✓
                </div>
                <h4 className="mb-2 text-base font-bold text-navy">{card.title}</h4>
                <p className="text-sm leading-relaxed text-ink-soft">{card.body}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* 5b. Tune Your Brain promo — member-benefit marketing copy only, no live game or auth-gated content */}
      <section className="px-4 sm:px-6 py-12 sm:py-16 lg:py-20 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-4xl xl:max-w-5xl 2xl:max-w-6xl overflow-hidden rounded-xl bg-white p-8 shadow-[0_4px_32px_-4px_rgba(31,58,84,0.09)] sm:p-12">
          <div className="mx-auto max-w-2xl text-center">
            <span className="eyebrow">Brain Builder</span>
            <h2 className="mt-3 text-3xl font-extrabold text-navy">
              Small games. Positive habits. A stronger you.
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-ink-soft">
              Quick interactive challenges help you practice gratitude, perspective, focus, kindness, healthy choices and other habits that support everyday well-being.
            </p>
            <Link
              href="/join"
              className="mt-7 inline-flex items-center justify-center rounded-lg bg-amber px-6 py-3 text-sm font-bold text-navy-dark no-underline shadow-[0_8px_24px_-6px_rgba(242,169,60,0.55)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark"
            >
              Join Fixer Nation
            </Link>
          </div>
        </div>
      </section>

      {/* 6. The Statement — signature section */}
      <section className="bg-forest px-4 sm:px-6 py-16 sm:py-24 lg:py-28 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl text-center">
          <p className="font-display text-[clamp(2rem,4.5vw,4rem)] font-normal italic leading-[1.25] text-amber">
            "There are no problems in life...
          </p>
          <p className="font-display text-[clamp(2rem,4.5vw,4rem)] font-normal italic leading-[1.25] text-amber">
            only issues and answers."
          </p>
          <p className="mt-8 text-xs font-bold uppercase tracking-[0.2em] text-amber/50">
            The Fixer Nation philosophy
          </p>
        </div>
      </section>

      {/* 7. Member Story */}
      <section className="px-4 sm:px-6 py-14 sm:py-20 lg:py-24 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem]">
          <div className="mx-auto mb-10 max-w-xl text-center">
            <h2 className="text-3xl font-extrabold text-navy">Real results from real members</h2>
          </div>
          <div className="grid overflow-hidden rounded-xl bg-white shadow-[0_4px_32px_-4px_rgba(31,58,84,0.10)] lg:grid-cols-[0.9fr_1.1fr]">
            <div className="flex items-center justify-center p-10 lg:p-12">
              <Image
                src="/images/review_profile.png"
                alt="Fixer Nation member"
                width={260}
                height={260}
                className="max-w-full"
              />
            </div>
            <div className="p-10 lg:p-14">
              <p className="text-xl font-semibold leading-snug text-navy">
                "Fixer Nation gave me a daily habit I could actually stick to. It was also the first place I felt comfortable asking real questions when I got stuck."
              </p>
              <p className="mt-5 text-sm font-bold text-ink-soft">Fixer Nation Community Member</p>
            </div>
          </div>
        </div>
      </section>

      {/* 8. CTA Band */}
      <section className="bg-navy px-4 sm:px-6 py-12 sm:py-16 lg:py-20 text-center lg:px-8 xl:px-10">
        <div className="mx-auto max-w-6xl xl:max-w-7xl 2xl:max-w-[88rem]">
          <span
            className="eyebrow"
            style={{ background: "rgba(255,255,255,0.14)", color: "#F2D9AE" }}
          >
            Ready to join?
          </span>
          <h2 className="mx-auto mt-4 max-w-xl text-3xl font-extrabold text-white">
            Stop mindlessly scrolling. Start purposefully growing.™
          </h2>
          <Link
            href="/join"
            className="mt-6 inline-flex items-center justify-center rounded-lg bg-amber px-8 py-3.5 text-sm font-bold text-navy-dark no-underline transition-all hover:-translate-y-0.5 hover:bg-amber-dark"
          >
            Join Fixer Nation
          </Link>
        </div>
      </section>

      {/* 9. Newsletter Band */}
      <section className="bg-navy-dark px-4 sm:px-6 py-10 sm:py-14 lg:py-16 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-lg text-center">
          <h2 className="text-2xl font-extrabold text-white">
            Get the Fixer Nation newsletter
          </h2>
          <p className="mt-3 text-sm text-white/70">
            A monthly email with book news, mindset prompts, and whatever Anthony is thinking about. No spam.
          </p>
          {subState === "done" ? (
            <div className="mt-6 rounded-xl bg-white/10 px-6 py-5 text-center">
              <p className="text-base font-extrabold text-white">You&apos;re subscribed!</p>
              <p className="mt-1 text-sm text-white/70">Thanks for signing up. We&apos;ll send you the newsletter when it goes out.</p>
            </div>
          ) : (
            <form className="mt-6 flex flex-wrap justify-center gap-2" onSubmit={handleSubscribe}>
              <input
                type="text"
                placeholder="First name (optional)"
                value={subFirstName}
                onChange={(e) => setSubFirstName(e.target.value)}
                className="min-w-[160px] flex-1 rounded-lg border-0 px-4 py-3 text-sm font-medium text-ink placeholder-ink-soft focus:outline-none focus:ring-2 focus:ring-amber"
              />
              <input
                type="email"
                placeholder="you@email.com"
                required
                value={subEmail}
                onChange={(e) => setSubEmail(e.target.value)}
                className="min-w-[200px] flex-1 rounded-lg border-0 px-4 py-3 text-sm font-medium text-ink placeholder-ink-soft focus:outline-none focus:ring-2 focus:ring-amber"
              />
              <button
                type="submit"
                disabled={subState === "submitting"}
                className="rounded-lg bg-amber px-6 py-3 text-sm font-bold text-navy-dark shadow-[0_12px_24px_-10px_rgba(242,169,60,0.65)] transition-all hover:-translate-y-0.5 hover:bg-amber-dark disabled:opacity-60"
              >
                {subState === "submitting" ? "Subscribing…" : "Subscribe"}
              </button>
              {subState === "error" && (
                <p className="w-full text-center text-xs text-red-300">{subError}</p>
              )}
            </form>
          )}
        </div>
      </section>
    </>
  );
};

HomePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;
export default HomePage;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const positivityBoost = await getTodaysPositivityBoost();
  ctx.res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  return { props: { positivityBoost } };
};
