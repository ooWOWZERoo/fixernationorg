import Head from "next/head";
import { useRouter } from "next/router";
import { useState } from "react";
import { AccountNav } from "@/components/account/AccountNav";
import { apiRequest, SimulatedBadge, TestBadge } from "@/components/admin/market/ui";
import { FormMessage, StatusChip, type Tone } from "@/components/dashboard/parts";
import type { ConnectState } from "@/lib/market/onboarding";

export const sellerCard = "rounded-2xl border border-navy/10 bg-white p-5 sm:p-6";
export const sellerPrimaryBtn =
  "inline-block rounded-lg bg-navy px-4 py-2.5 text-sm font-bold text-white no-underline hover:bg-navy-dark hover:text-white disabled:cursor-not-allowed disabled:opacity-60";
export const sellerQuietBtn =
  "inline-block rounded-lg border border-navy/20 bg-white px-4 py-2 text-sm font-semibold text-navy no-underline hover:border-navy/40 disabled:cursor-not-allowed disabled:opacity-60";

export const sellerInput =
  "w-full rounded-lg border border-navy/20 bg-white px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-ink-soft";
export const sellerLabel = "mb-1 block text-sm font-bold text-navy";
export const sellerHelp = "mt-1 text-xs text-ink-soft";

/** A path with the seller choice and any extra query values. Safe for ids. */
export function sellerUrl(path: string, sellerId: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({ sellerId, ...extra });
  return path + "?" + q.toString();
}

const CONNECT_CHIP: Record<ConnectState, { tone: Tone; text: string }> = {
  not_started: { tone: "neutral", text: "Not started" },
  details_needed: { tone: "watch", text: "Stripe needs more from you" },
  in_review: { tone: "watch", text: "Stripe is reviewing" },
  ready: { tone: "ok", text: "Ready for payouts" },
};

export function ConnectChip({ state, simulated }: { state: ConnectState; simulated: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="connect-status">
      <StatusChip tone={CONNECT_CHIP[state].tone}>{CONNECT_CHIP[state].text}</StatusChip>
      {simulated && <SimulatedBadge />}
    </span>
  );
}

export function SellerShell({ title, tab, isTest = false, children }: { title: string; tab: string; isTest?: boolean; children: React.ReactNode }) {
  return (
    <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
      <Head><title>{`${tab} | Fixer Nation`}</title></Head>
      <AccountNav />
      <h1 className="mt-6 font-display text-3xl font-normal text-navy">{title}</h1>
      {isTest && <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-soft"><TestBadge /> This is a test seller, set up to try things out.</p>}
      {children}
    </section>
  );
}

export const withSeller = (path: string, sellerId: string) => path + "?sellerId=" + encodeURIComponent(sellerId);

/** Opens Stripe setup. In simulated mode it says so, and stays on this site. */
export function StartConnectButton({ sellerId, simulated, label }: { sellerId: string; simulated: boolean; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ url: string; simulated: boolean }>(withSeller("/api/market/seller/connect/start", sellerId), { method: "POST", body: {} });
    if (!res.ok) {
      setBusy(false);
      setError(res.error);
      return;
    }
    if (res.data.simulated) {
      const url = new URL(res.data.url);
      await router.push(url.pathname + url.search);
      setBusy(false);
    } else window.location.assign(res.data.url);
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={start} disabled={busy} className={sellerPrimaryBtn}>
          {busy ? "Opening..." : simulated ? "Run simulated Stripe setup" : label}
        </button>
        {simulated && <SimulatedBadge />}
      </div>
      {simulated && <p className="mt-2 text-xs text-ink-soft">This is a test site. The button fills in pretend Stripe details, and no real account is made.</p>}
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </div>
  );
}
