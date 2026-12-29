import Head from "next/head";
import Link from "next/link";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { AutoDeliveryPanel } from "@/components/admin/market/AutoDeliveryPanel";
import { BookingReminderPanel } from "@/components/admin/market/BookingReminderPanel";
import { CaseSweepPanel } from "@/components/admin/market/CaseSweepPanel";
import { RehearsalPanel } from "@/components/admin/market/RehearsalPanel";
import { ReservationsPanel } from "@/components/admin/market/ReservationsPanel";
import { RulesForm } from "@/components/admin/market/RulesForm";
import { ConfirmDialog } from "@/components/admin/market/ui";
import { StatusChip, type Tone } from "@/components/dashboard/parts";
import { loadMarketOverview, type MarketOverview } from "@/lib/market/overview";
import type { ProbeState } from "@/lib/market/readiness";
import { loadPolicyStates } from "@/lib/market/policy";
import { loadRehearsalView, type RehearsalView } from "@/lib/market/rehearsal";
import { loadRuleStates } from "@/lib/market/rules";
import type { RuleState } from "@/lib/market/rules-core";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  overview: MarketOverview;
  canEdit: boolean;
  rules: RuleState[];
  policyUnset: number;
  rehearsal: RehearsalView;
}

type ToggleKey = "market.enabled" | "market.automaticTax" | "market.checkoutEnabled" | "market.bookingEnabled" | "market.headerLink" | "market.rehearsal";

const TOGGLES: { key: ToggleKey; field: "enabled" | "automaticTax" | "checkoutEnabled" | "bookingEnabled" | "headerLink" | "rehearsal"; label: string; help: string }[] = [
  { key: "market.enabled", field: "enabled", label: "Marketplace", help: "The master switch. While it's off, every other setting is ignored." },
  { key: "market.automaticTax", field: "automaticTax", label: "Automatic tax", help: "Lets Stripe work out sales tax at checkout. Production won't allow checkout until this is on." },
  { key: "market.checkoutEnabled", field: "checkoutEnabled", label: "Checkout", help: "Lets buyers pay for marketplace orders." },
  { key: "market.bookingEnabled", field: "bookingEnabled", label: "Service bookings", help: "Lets buyers book services." },
  { key: "market.headerLink", field: "headerLink", label: "Header link", help: "Shows a Fixer Market link at the top of the site, and lets search engines list the marketplace pages. It only works while the marketplace is on." },
  { key: "market.rehearsal", field: "rehearsal", label: "Rehearsal", help: "Lets only the buyers and sellers listed under Rehearsal use checkout while Checkout is off. On the production site this charges real cards." },
];

const PROBE_TEXT: Record<ProbeState, { tone: Tone; text: string }> = {
  unchecked: { tone: "neutral", text: "Not checked yet" },
  enabled: { tone: "ok", text: "Enabled" },
  not_enabled: { tone: "action", text: "Not enabled" },
  unknown: { tone: "watch", text: "Could not tell" },
};

const KEY_MODE_TEXT: Record<MarketOverview["readiness"]["keyMode"], string> = {
  missing: "No key set",
  test: "Test mode",
  live: "Live mode",
  unrecognized: "Not recognised",
};

const AdminMarketPage: NextPageWithLayout<Props> = ({ overview: initial, canEdit, rules, policyUnset, rehearsal }) => {
  const [overview, setOverview] = useState(initial);
  const [saving, setSaving] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ key: string; value: string } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [probes, setProbes] = useState<{ connect: ProbeState; tax: ProbeState }>({ connect: "unchecked", tax: "unchecked" });
  const [checking, setChecking] = useState(false);

  async function change(key: string, value: string) {
    setSaving(key);
    setMessage(null);
    try {
      const r = await fetch("/api/admin/market/flags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      const j = await r.json();
      if (!r.ok) setMessage({ ok: false, text: j.error ?? "That change could not be saved. Try again." });
      else {
        setOverview({ flags: j.flags, effective: j.effective, environment: j.environment, readiness: j.readiness });
        setMessage({ ok: true, text: "Saved. Changes can take up to 30 seconds to show everywhere." });
      }
    } catch {
      setMessage({ ok: false, text: "That change could not be saved. Try again." });
    } finally {
      setSaving(null);
    }
  }

  /** The master switch, live mode and starting a rehearsal ask first. Everything else saves straight away. */
  function request(key: string, value: string) {
    if (key === "market.enabled" || (key === "market.stripeMode" && value === "live") || (key === "market.rehearsal" && value === "1")) setConfirming({ key, value });
    else change(key, value);
  }

  async function runChecks() {
    setChecking(true);
    try {
      const r = await fetch("/api/admin/market/readiness", { method: "POST" });
      if (r.ok) setProbes(await r.json());
      else setProbes({ connect: "unknown", tax: "unknown" });
    } catch {
      setProbes({ connect: "unknown", tax: "unknown" });
    } finally {
      setChecking(false);
    }
  }

  const { flags, effective, environment, readiness } = overview;
  const locked = flags.enabled && !effective.enabled;
  const banner = effective.enabled
    ? "The marketplace is on. Visitors can see /market."
    : locked
      ? "The switch is on, but this is the production site and it's locked, so the marketplace stays hidden until a deliberate release unlocks it."
      : "The marketplace is off. Visitors can't see /market.";
  const bannerCls = effective.enabled
    ? "border-green-200 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950 dark:text-green-100"
    : locked
      ? "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
      : "border-navy/10 bg-cream-panel text-navy dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";

  const goingLive = confirming?.key === "market.stripeMode";
  const rehearsing = confirming?.key === "market.rehearsal";
  const turningOn = confirming?.value === "1";
  const confirmTitle = rehearsing ? "Start the rehearsal?" : goingLive ? "Switch Stripe to live mode?" : turningOn ? "Turn the marketplace on?" : "Turn the marketplace off?";
  const confirmText = rehearsing
    ? environment.production
      ? "Real money will move. The buyers on the list can pay the sellers on the list with real cards. Checkout stays closed for everyone else, and the launch gate isn't signed by this."
      : "Only the buyers and sellers on the lists will be able to use checkout while Checkout is off. On the production site, real money will move."
    : goingLive
    ? "Marketplace payments, refunds and payouts will move real money through the live Stripe account."
    : !turningOn
      ? "Visitors won't be able to open /market, and sellers won't be able to open their seller pages. Nothing is deleted."
      : environment.productionUnlocked
        ? "Visitors will be able to open /market, and sellers will be able to open their seller pages. It can take up to 30 seconds."
        : "This is the production site and it's still locked, so visitors won't see anything yet. The switch will count as soon as the site is unlocked.";

  const rowCls = "flex flex-wrap items-center justify-between gap-2 py-2";
  const labelCls = "text-sm font-semibold text-navy dark:text-white";

  return (
    <div className="w-full">
      <Head><title>Marketplace | Admin</title></Head>
      <h1 className="font-display text-3xl font-normal text-navy dark:text-white sm:text-4xl">Marketplace</h1>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-soft dark:text-slate-300 sm:text-base">
        Fixer Market is the marketplace for multiple sellers that we&apos;re building. It stays off until a Super Admin turns it on here.
      </p>

      <p role="status" className={`mt-5 rounded-xl border p-4 text-sm font-semibold ${bannerCls}`}>{banner}</p>

      <section aria-labelledby="flags-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="flags-title" className="font-display text-2xl font-normal text-navy dark:text-white">Switches</h2>
          <span className="text-xs text-ink-soft dark:text-slate-300">Environment: {environment.name}</span>
        </div>
        {!canEdit && <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">Only a Super Admin can change these settings.</p>}
        <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">
          {flags.payoutsPaused ? "Payouts to sellers are paused. " : "These don't stop payouts to sellers. "}
          <Link href="/admin/market/payouts" className="font-bold text-navy underline underline-offset-2 dark:text-sky-200">{flags.payoutsPaused ? "See why" : "Pause them on the Payouts page"}</Link>
        </p>

        {environment.production && (
          <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">
            Checkout, service bookings and the header link can only be turned on here once all six launch gate items are signed. A rehearsal doesn&apos;t need them, but it only works for the people you list.{" "}
            <Link href="/admin/market/launch-gate" className="font-bold text-navy underline underline-offset-2 dark:text-sky-200">Open the launch gate</Link>
          </p>
        )}

        <fieldset className="mt-5 space-y-4" disabled={!canEdit || saving !== null}>
          <legend className="sr-only">Marketplace switches</legend>
          {TOGGLES.map((t) => (
            <label key={t.key} className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={flags[t.field]}
                onChange={(e) => request(t.key, e.target.checked ? "1" : "0")}
                className="mt-1 h-4 w-4 rounded border-navy/30"
              />
              <span>
                <span className={labelCls}>{t.label}</span>
                <span className="block text-xs text-ink-soft dark:text-slate-300">{t.help}</span>
              </span>
            </label>
          ))}
          <label className="block text-sm">
            <span className={labelCls}>Stripe mode</span>
            <select
              value={flags.stripeMode}
              onChange={(e) => request("market.stripeMode", e.target.value)}
              className="mt-1 block w-48 rounded-lg border-navy/15 text-sm"
            >
              <option value="simulated">Simulated</option>
              <option value="test">Test</option>
              {(environment.liveModeAllowed || flags.stripeMode === "live") && <option value="live">Live</option>}
            </select>
            <span className="mt-1 block text-xs text-ink-soft dark:text-slate-300">
              Simulated uses pretend Stripe accounts and payouts, and only works on the Preview site. Test uses the real Stripe API and needs a test key. Live moves real money. It needs a live key, and you only see it on the production site once the marketplace is unlocked.
            </span>
          </label>
        </fieldset>
        {message && (
          <p role="status" className={`mt-4 text-sm ${message.ok ? "text-forest dark:text-green-300" : "text-red-700 dark:text-red-300"}`}>{message.text}</p>
        )}
      </section>

      <ConfirmDialog
        open={confirming !== null}
        title={confirmTitle}
        confirmLabel={rehearsing ? "Start rehearsal" : goingLive ? "Switch to live" : turningOn ? "Turn it on" : "Turn it off"}
        tone={rehearsing || goingLive || !turningOn ? "danger" : "primary"}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (!confirming) return;
          setConfirming(null);
          change(confirming.key, confirming.value);
        }}
      >
        <p>{confirmText}</p>
      </ConfirmDialog>

      <RehearsalPanel initial={rehearsal} state={effective.rehearsal} canEdit={canEdit} />

      <RulesForm initial={rules} canEdit={canEdit} />

      <section aria-labelledby="policy-link-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        <h2 id="policy-link-title" className="font-display text-2xl font-normal text-navy dark:text-white">Trust and protection policy</h2>
        <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
          Holds, returns, buyer protection, disputes, reviews and scorecards each wait for a value you set.{" "}
          {policyUnset === 0 ? "Every one is set." : policyUnset + (policyUnset === 1 ? " isn't" : " aren't") + " set yet."}
        </p>
        <Link href="/admin/market/policy" className="mt-3 inline-block text-sm font-bold text-navy underline underline-offset-2 dark:text-sky-200">Open the policy page</Link>
      </section>

      <ReservationsPanel />

      <AutoDeliveryPanel />

      <CaseSweepPanel />

      <BookingReminderPanel />

      <section aria-labelledby="ready-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="ready-title" className="font-display text-2xl font-normal text-navy dark:text-white">Stripe readiness</h2>
          {canEdit && (
            <button type="button" onClick={runChecks} disabled={checking} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
              {checking ? "Checking..." : "Run checks"}
            </button>
          )}
        </div>
        <p className="mt-2 text-sm text-ink-soft dark:text-slate-300">A quick look at what&apos;s set up. No secrets are shown.</p>
        <dl className="mt-4 divide-y divide-navy/10 dark:divide-slate-700">
          <div className={rowCls}><dt className={labelCls}>Stripe key mode</dt><dd><StatusChip tone={readiness.keyMode === "test" ? "ok" : readiness.keyMode === "live" ? "watch" : "action"}>{KEY_MODE_TEXT[readiness.keyMode]}</StatusChip></dd></div>
          <div className={rowCls}><dt className={labelCls}>Webhook signing secret</dt><dd><StatusChip tone={readiness.webhookSecretPresent ? "ok" : "watch"}>{readiness.webhookSecretPresent ? "Present" : "Missing"}</StatusChip></dd></div>
          <div className={rowCls}><dt className={labelCls}>Connect</dt><dd><StatusChip tone={PROBE_TEXT[probes.connect].tone}>{PROBE_TEXT[probes.connect].text}</StatusChip></dd></div>
          <div className={rowCls}><dt className={labelCls}>Stripe Tax</dt><dd><StatusChip tone={PROBE_TEXT[probes.tax].tone}>{PROBE_TEXT[probes.tax].text}</StatusChip></dd></div>
        </dl>
        {canEdit && <p className="mt-4 text-xs text-ink-soft dark:text-slate-300">These checks make read-only calls to Stripe. Only a Super Admin can run them.</p>}
      </section>
    </div>
  );
};

AdminMarketPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session || !["ADMIN", "SUPER_ADMIN"].includes(session.user.adminRole)) {
    return { redirect: { destination: `/signin?callbackUrl=${encodeURIComponent(context.resolvedUrl)}`, permanent: false } };
  }
  const [overview, rules, policies, rehearsal] = await Promise.all([loadMarketOverview({ fresh: true }), loadRuleStates(), loadPolicyStates(), loadRehearsalView()]);
  return { props: { overview, rules, rehearsal, policyUnset: policies.filter((p) => !p.configured).length, canEdit: session.user.adminRole === "SUPER_ADMIN" } };
};

export default AdminMarketPage;
