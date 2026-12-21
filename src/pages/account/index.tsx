import Head from "next/head";
import Link from "next/link";
import { AccountNav } from "@/components/account/AccountNav";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { FormMessage } from "@/components/dashboard/parts";
import { PushNotificationToggle } from "@/components/PushNotificationToggle";
import type { NextPageWithLayout } from "@/types/next";

type ConsentTopic = "MORNING_BOOST" | "CAMPAIGNS" | "NEWSLETTERS" | "PRODUCT_UPDATES";

const EMAIL_PREF_TOPICS: { key: ConsentTopic; label: string; description: string }[] = [
  { key: "MORNING_BOOST", label: "Morning Boost", description: "Get the daily Morning Boost email, a short video to start your day." },
  { key: "CAMPAIGNS", label: "Promos & offers", description: "Deals, discounts, and time-limited offers from Fixer Nation." },
  { key: "NEWSLETTERS", label: "Newsletter", description: "A periodic roundup of what's happening at Fixer Nation." },
  { key: "PRODUCT_UPDATES", label: "Product updates", description: "New features and changes as we roll them out." },
];

// Same category keys as TEMPLATE_CATEGORIES in src/pages/admin/automations/index.tsx,
// with member-friendly labels instead of the admin picker's internal
// taxonomy names. Only categories with at least one live (non-MANUAL, active)
// automation are actually shown to the member -- see `liveCategories` below --
// so this list can stay ahead of what's wired without confusing anyone with
// a toggle that currently does nothing.
const AUTOMATION_CATEGORIES: { key: string; label: string }[] = [
  { key: "lead", label: "Lead generation" },
  { key: "cart", label: "Membership checkout" },
  { key: "books", label: "Books" },
  { key: "curriculum", label: "Challenges & games" },
  { key: "marketing", label: "Marketing" },
  { key: "success", label: "Community & milestones" },
  { key: "payments", label: "Payments & ops" },
  { key: "trial", label: "Free trial emails" },
];

interface Props {
  user: {
    name: string | null;
    email: string;
    hasPassword: boolean;
    emailPrefs: Record<ConsentTopic, boolean>;
    role: string;
    automationsOptedOutAll: boolean;
    automationCategoryOptOuts: string[];
    liveAutomationCategories: string[];
  };
}

const AccountSettingsPage: NextPageWithLayout<Props> = ({ user }) => {
  const isProvider = user.role === "PROVIDER";
  const [name, setName] = useState(user.name ?? "");
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMsg, setNameMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [emailPrefs, setEmailPrefs] = useState(user.emailPrefs);
  const [prefsSaving, setPrefsSaving] = useState<ConsentTopic | null>(null);
  const [prefsMsg, setPrefsMsg] = useState<{ topic: ConsentTopic; ok: boolean; text: string } | null>(null);

  const [optedOutAll, setOptedOutAll] = useState(user.automationsOptedOutAll);
  const [categoryOptOuts, setCategoryOptOuts] = useState<string[]>(user.automationCategoryOptOuts);
  const [automationSaving, setAutomationSaving] = useState<string | null>(null);
  const [automationMsg, setAutomationMsg] = useState<{ key: string; ok: boolean; text: string } | null>(null);
  const liveCategories = AUTOMATION_CATEGORIES.filter((cat) => user.liveAutomationCategories.includes(cat.key));

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    setNameSaving(true);
    setNameMsg(null);
    try {
      const res = await fetch("/api/account/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "name", name }),
      });
      const data = await res.json();
      setNameMsg(res.ok ? { ok: true, text: "Name updated." } : { ok: false, text: data.error ?? "Something went wrong." });
    } catch {
      setNameMsg({ ok: false, text: "Couldn't save that. Please try again." });
    } finally {
      setNameSaving(false);
    }
  }

  async function saveEmailPref(topic: ConsentTopic, checked: boolean) {
    setPrefsSaving(topic);
    setPrefsMsg(null);
    setEmailPrefs((prev) => ({ ...prev, [topic]: checked }));
    let ok = false;
    let error = "Something went wrong.";
    try {
      const res = await fetch("/api/account/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "emailPrefs", topic, optedIn: checked }),
      });
      ok = res.ok;
      if (!ok) error = (await res.json()).error ?? error;
    } catch {
      error = "Couldn't save that. Please try again.";
    }
    // A failed save must not leave the box showing a choice that was never stored.
    if (!ok) setEmailPrefs((prev) => ({ ...prev, [topic]: !checked }));
    setPrefsMsg(ok ? { topic, ok: true, text: "Saved." } : { topic, ok: false, text: error });
    setTimeout(() => setPrefsMsg(null), 2500);
    setPrefsSaving(null);
  }

  async function saveOptOutAll(checked: boolean) {
    setAutomationSaving("all");
    setAutomationMsg(null);
    setOptedOutAll(checked);
    let ok = false;
    let error = "Something went wrong.";
    try {
      const res = await fetch("/api/account/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "automationOptOutAll", optedOutAll: checked }),
      });
      ok = res.ok;
      if (!ok) error = (await res.json()).error ?? error;
    } catch {
      error = "Couldn't save that. Please try again.";
    }
    if (!ok) setOptedOutAll(!checked);
    setAutomationMsg(ok ? { key: "all", ok: true, text: "Saved." } : { key: "all", ok: false, text: error });
    setTimeout(() => setAutomationMsg(null), 2500);
    setAutomationSaving(null);
  }

  async function saveCategoryOptOut(category: string, on: boolean) {
    // Checkbox shows "on" = category NOT opted out, so toggling off adds it to the opt-out list.
    const optedOut = !on;
    setAutomationSaving(category);
    setAutomationMsg(null);
    setCategoryOptOuts((prev) => (optedOut ? [...prev.filter((c) => c !== category), category] : prev.filter((c) => c !== category)));
    let ok = false;
    let error = "Something went wrong.";
    try {
      const res = await fetch("/api/account/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "automationCategoryOptOut", category, optedOut }),
      });
      ok = res.ok;
      if (!ok) error = (await res.json()).error ?? error;
    } catch {
      error = "Couldn't save that. Please try again.";
    }
    if (!ok) {
      setCategoryOptOuts((prev) => (optedOut ? prev.filter((c) => c !== category) : [...prev.filter((c) => c !== category), category]));
    }
    setAutomationMsg(ok ? { key: category, ok: true, text: "Saved." } : { key: category, ok: false, text: error });
    setTimeout(() => setAutomationMsg(null), 2500);
    setAutomationSaving(null);
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPw !== confirmPw) {
      setPwMsg({ ok: false, text: "Passwords don't match." });
      return;
    }
    setPwSaving(true);
    setPwMsg(null);
    try {
      const res = await fetch("/api/account/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "password", currentPassword: currentPw, newPassword: newPw }),
      });
      const data = await res.json();
      if (res.ok) {
        setPwMsg({ ok: true, text: "Password updated." });
        setCurrentPw("");
        setNewPw("");
        setConfirmPw("");
      } else {
        setPwMsg({ ok: false, text: data.error ?? "Something went wrong." });
      }
    } catch {
      setPwMsg({ ok: false, text: "Couldn't save that. Please try again." });
    } finally {
      setPwSaving(false);
    }
  }

  return (
    <>
      <Head>
        <title>Account Settings — Fixer Nation</title>
      </Head>

      <section className="px-4 sm:px-6 py-10 sm:py-12 lg:py-14 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          <AccountNav />
          <h1 className="mt-4 text-3xl font-display font-normal tracking-normal text-navy">Account Settings</h1>
          <p className="mt-1 text-sm text-ink-soft">{user.email}</p>

          <div className="mt-6 grid gap-4 sm:grid-cols-2"><article className="rounded-2xl border border-navy/10 bg-white p-5"><h2 className="font-display text-2xl font-normal text-navy">Your profile</h2><p className="mt-2 text-sm text-ink-soft">Manage your personal experience and directory presence.</p><Link href="/account/profile" className="mt-4 inline-block rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">My profile →</Link></article><article className="rounded-2xl border border-navy/10 bg-white p-5"><h2 className="font-display text-2xl font-normal text-navy">Membership &amp; billing</h2><p className="mt-2 text-sm text-ink-soft">Review your membership, subscription and payment preferences.</p><Link href="/account/billing" className="mt-4 inline-block rounded-lg border border-navy/15 px-4 py-2 text-sm font-bold text-navy no-underline">Manage billing →</Link></article></div>
          {/* Display name */}
          <form id="display-name" onSubmit={saveName} className="mt-10 scroll-mt-6 space-y-4 rounded-2xl border border-navy/8 bg-white p-6">
            <h2 id="display-name-heading" className="text-base font-extrabold text-navy">Display name</h2>
            <div>
              <input
                type="text"
                aria-labelledby="display-name-heading"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                maxLength={100}
                required
                className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy"
              />
            </div>
            {nameMsg && (
              <FormMessage ok={nameMsg.ok}>{nameMsg.text}</FormMessage>
            )}
            <button
              type="submit"
              disabled={nameSaving}
              className="rounded-[10px] bg-navy px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-dark disabled:opacity-50 transition-colors"
            >
              {nameSaving ? "Saving…" : "Save name"}
            </button>
          </form>

          {/* Email preferences */}
          <div id="email-preferences" className="mt-6 scroll-mt-6 rounded-2xl border border-navy/8 bg-white p-6">
            <h2 className="text-base font-extrabold text-navy">Email preferences</h2>

            <h3 className="mt-5 text-sm font-bold uppercase tracking-wide text-ink-soft">Subscriptions</h3>
            <div className="mt-3 space-y-4">
              {EMAIL_PREF_TOPICS.map((topic) => (
                <div key={topic.key}>
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      checked={emailPrefs[topic.key]}
                      disabled={prefsSaving === topic.key}
                      onChange={(e) => saveEmailPref(topic.key, e.target.checked)}
                      className="mt-0.5 h-4 w-4 cursor-pointer accent-navy"
                    />
                    <span>
                      <span className="block text-sm font-semibold text-ink">{topic.label}</span>
                      <span className="block text-sm text-ink-soft">{topic.description}</span>
                    </span>
                  </label>
                  {prefsMsg?.topic === topic.key && (
                    <FormMessage ok={prefsMsg.ok}>{prefsMsg.text}</FormMessage>
                  )}
                </div>
              ))}
            </div>
            <PushNotificationToggle />

            {/* Automated emails — only categories with a live automation are shown */}
            {liveCategories.length > 0 && (
              <>
                <h3 className="mt-6 border-t border-navy/8 pt-5 text-sm font-bold uppercase tracking-wide text-ink-soft">
                  Automated & activity emails
                </h3>
                <p className="mt-1 text-sm text-ink-soft">
                  Celebration and progress emails that follow what you do in Fixer Nation, such as challenges, pathways, check-ins, recognitions and Brain Builder.
                </p>
                <div className="mt-3">
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      checked={optedOutAll}
                      disabled={automationSaving === "all"}
                      onChange={(e) => saveOptOutAll(e.target.checked)}
                      className="mt-0.5 h-4 w-4 cursor-pointer accent-navy"
                    />
                    <span>
                      <span className="block text-sm font-semibold text-ink">Turn off all automated emails</span>
                      <span className="block text-sm text-ink-soft">Stop every automated email below, regardless of category.</span>
                    </span>
                  </label>
                  {automationMsg?.key === "all" && (
                    <FormMessage ok={automationMsg.ok}>{automationMsg.text}</FormMessage>
                  )}
                </div>
                <div className={`mt-4 space-y-4 border-t border-navy/8 pt-4 ${optedOutAll ? "opacity-40" : ""}`}>
                  {liveCategories.map((cat) => {
                    const isOn = !categoryOptOuts.includes(cat.key);
                    return (
                      <div key={cat.key}>
                        <label className="flex cursor-pointer items-start gap-3">
                          <input
                            type="checkbox"
                            checked={isOn}
                            disabled={optedOutAll || automationSaving === cat.key}
                            onChange={(e) => saveCategoryOptOut(cat.key, e.target.checked)}
                            className="mt-0.5 h-4 w-4 cursor-pointer accent-navy disabled:cursor-not-allowed"
                          />
                          <span className="block text-sm font-semibold text-ink">{cat.label}</span>
                        </label>
                        {automationMsg?.key === cat.key && (
                          <FormMessage ok={automationMsg.ok}>{automationMsg.text}</FormMessage>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Password */}
          {user.hasPassword ? (
            <form id="password" onSubmit={savePassword} className="mt-6 scroll-mt-6 space-y-4 rounded-2xl border border-navy/8 bg-white p-6">
              <h2 className="text-base font-extrabold text-navy">Change password</h2>
              <div>
                <label htmlFor="pw-current" className="mb-1 block text-sm font-bold text-navy">Current password</label>
                <input
                  id="pw-current"
                  type="password"
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  autoComplete="current-password"
                  required
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy"
                />
              </div>
              <div>
                <label htmlFor="pw-new" className="mb-1 block text-sm font-bold text-navy">New password</label>
                <input
                  id="pw-new"
                  type="password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy"
                />
              </div>
              <div>
                <label htmlFor="pw-confirm" className="mb-1 block text-sm font-bold text-navy">Confirm new password</label>
                <input
                  id="pw-confirm"
                  type="password"
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                  required
                  className="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-navy focus:outline-none focus:ring-1 focus:ring-navy"
                />
              </div>
              {pwMsg && (
                <FormMessage ok={pwMsg.ok}>{pwMsg.text}</FormMessage>
              )}
              <button
                type="submit"
                disabled={pwSaving}
                className="rounded-[10px] bg-navy px-5 py-2.5 text-sm font-bold text-white hover:bg-navy-dark disabled:opacity-50 transition-colors"
              >
                {pwSaving ? "Saving…" : "Update password"}
              </button>
            </form>
          ) : (
            <div className="mt-6 rounded-2xl border border-navy/8 bg-white p-6">
              <h2 className="text-base font-extrabold text-navy">Password</h2>
              <p className="mt-2 text-sm text-ink-soft">
                This account uses social sign-in and does not have a password.
              </p>
            </div>
          )}

          {/* Next likely steps */}
          <nav aria-label="Related account pages" className="mt-8 rounded-2xl border border-navy/10 bg-cream-panel p-5">
            <p className="mb-3 text-xs font-bold uppercase tracking-widest text-navy">Also in your account</p>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <li>
                <Link href="/account/security" className="font-semibold text-navy underline underline-offset-2 hover:text-navy-dark">
                  Security and two-step sign-in
                </Link>
              </li>
              <li>
                <Link href="/account/billing" className="font-semibold text-navy underline underline-offset-2 hover:text-navy-dark">
                  Billing and plan
                </Link>
              </li>
              <li>
                <Link href="/account/profile" className="font-semibold text-navy underline underline-offset-2 hover:text-navy-dark">
                  My profile
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </section>
    </>
  );
};

AccountSettingsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) {
    return {
      redirect: {
        destination: `/signin?callbackUrl=${encodeURIComponent("/account")}`,
        permanent: false,
      },
    };
  }

  // automationsOptedOutAll / automationCategoryOptOuts are new User scalar
  // fields not yet in the locally-generated Prisma client types (regenerates
  // on Vercel build) -- fetch without `select` and cast rather than naming
  // them in a typed select.
  const user = await db.user.findUnique({
    where: { id: session.user.id },
    include: {
      crmContact: {
        select: {
          consents: {
            where: { topic: { in: ["MORNING_BOOST", "CAMPAIGNS", "NEWSLETTERS", "PRODUCT_UPDATES"] } },
            select: { topic: true, optedIn: true },
          },
        },
      },
    },
  });

  const automationFields = user as unknown as {
    automationsOptedOutAll?: boolean;
    automationCategoryOptOuts?: string[];
  } | null;

  // Only surface a category toggle once something real is actually wired
  // to it -- most of the 7 categories are still MANUAL-only drafts, and a
  // toggle that changes nothing today is more confusing than no toggle.
  type JourneyDb = {
    automationJourney: {
      findMany: (a: unknown) => Promise<{ category: string | null }[]>;
    };
  };
  const journeyDb = db as never as JourneyDb;
  const liveJourneys = await journeyDb.automationJourney.findMany({
    where: { active: true, trigger: { not: "MANUAL" }, category: { not: null } },
    distinct: ["category"],
    select: { category: true },
  });
  const liveAutomationCategories = liveJourneys.map((j) => j.category).filter((c): c is string => !!c);

  const consentByTopic = new Map(user?.crmContact?.consents.map((c) => [c.topic, c.optedIn]) ?? []);

  // Morning Boost predates consent tracking, so a missing row defaults to
  // opted-in (falls back to the legacy boolean) to avoid silently
  // unsubscribing existing recipients. The other topics never had an
  // implicit opt-in, so a missing row means "never asked" -> defaults off.
  const emailPrefs = {
    MORNING_BOOST: consentByTopic.get("MORNING_BOOST") ?? (user?.morningBoostEmails ?? true),
    CAMPAIGNS: consentByTopic.get("CAMPAIGNS") ?? false,
    NEWSLETTERS: consentByTopic.get("NEWSLETTERS") ?? false,
    PRODUCT_UPDATES: consentByTopic.get("PRODUCT_UPDATES") ?? false,
  };

  return {
    props: {
      user: {
        name: user?.name ?? null,
        email: user?.email ?? session.user.email ?? "",
        hasPassword: !!user?.passwordHash,
        emailPrefs,
        role: session.user.role ?? "CONSUMER",
        automationsOptedOutAll: automationFields?.automationsOptedOutAll ?? false,
        automationCategoryOptOuts: automationFields?.automationCategoryOptOuts ?? [],
        liveAutomationCategories,
      },
    },
  };
};

export default AccountSettingsPage;
