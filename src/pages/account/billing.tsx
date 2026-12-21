import Head from "next/head";
import Link from "next/link";
import { AccountNav } from "@/components/account/AccountNav";
import { AnimatedNumber } from "@/components/dashboard/AnimatedNumber";
import { FormMessage, FreshnessBar, Panel, StatusChip, type Tone } from "@/components/dashboard/parts";
import { useState } from "react";
import { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { db } from "@/lib/db";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { billingHero, billingNotes, formatPrice } from "@/lib/billing-insights";
import type { NextPageWithLayout } from "@/types/next";

interface MembershipInfo {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  planName: string;
  interval: string;
  amount: number;
}

interface Props {
  membership: MembershipInfo | null;
  hasStripeCustomer: boolean;
  checkoutSuccess: boolean;
  loadedAt: string;
}

type MembershipDb = {
  userMembership: {
    findUnique: (a: unknown) => Promise<{
      status: string;
      currentPeriodEnd: Date | null;
      cancelAtPeriodEnd: boolean;
      trialEnd: Date | null;
      price: { interval: string; amount: number; product: { name: string } };
    } | null>;
  };
};

const STATUS_LABEL: Record<string, string> = {
  ACTIVE: "Active",
  TRIALING: "Free trial",
  PAST_DUE: "Payment past due",
  CANCELED: "Canceled",
  INCOMPLETE: "Incomplete",
};

const STATUS_TONE: Record<string, Tone> = {
  ACTIVE: "ok",
  TRIALING: "ok",
  PAST_DUE: "action",
  CANCELED: "neutral",
  INCOMPLETE: "watch",
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

const BillingPage: NextPageWithLayout<Props> = ({ membership, hasStripeCustomer, checkoutSuccess, loadedAt }) => {
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);

  async function openPortal() {
    setPortalLoading(true);
    setPortalError(null);
    try {
      const res = await fetch("/api/checkout/portal", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to open billing portal");
      window.location.href = data.url;
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : "Something went wrong");
      setPortalLoading(false);
    }
  }

  const input = membership ? { ...membership, now: loadedAt } : null;
  const hero = input ? billingHero(input, formatDate) : null;
  const notes = input ? billingNotes(input) : [];

  return (
    <>
      <Head>
        <title>Billing — Fixer Nation</title>
      </Head>

      <section className="px-4 sm:px-6 py-10 sm:py-12 lg:py-14 lg:px-8 xl:px-10">
        <div className="mx-auto max-w-3xl md:max-w-4xl xl:max-w-5xl 2xl:max-w-6xl">
          <AccountNav />

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-3xl font-display font-normal tracking-normal text-navy">Billing</h1>
            <FreshnessBar loadedAt={loadedAt} />
          </div>

          {checkoutSuccess && (
            <div role="status" className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4 text-sm text-emerald-900">
              {membership && ["ACTIVE", "TRIALING"].includes(membership.status) ? "Your membership is active. Welcome to Fixer Nation!" : "Waiting for Stripe to confirm your membership. Refresh this page before starting another checkout."}
            </div>
          )}

          {membership && hero ? (
            <>
              <div className="mt-8 rounded-2xl bg-navy p-6 text-white shadow-[0_16px_34px_-22px_rgba(20,40,56,0.5)] lg:p-8">
                <p className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-amber">
                  {membership.status === "PAST_DUE" && (
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber motion-safe:animate-pulse" />
                  )}
                  {hero.eyebrow}
                </p>
                {hero.value !== null ? (
                  <p className="mt-3 flex items-baseline gap-3">
                    <AnimatedNumber value={hero.value} className="font-display text-6xl leading-none text-white" />
                    <span className="text-lg font-semibold text-slate-200">{hero.value === 1 ? "day" : "days"}</span>
                  </p>
                ) : (
                  <p className="mt-3 font-display text-4xl leading-tight text-white">{membership.planName}</p>
                )}
                {hero.line && <p className="mt-3 text-sm text-slate-200">{hero.line}</p>}
                <button
                  type="button"
                  onClick={openPortal}
                  disabled={portalLoading}
                  className="mt-5 rounded-lg bg-amber px-4 py-2 text-sm font-bold text-navy-dark transition-colors hover:bg-amber-dark disabled:opacity-60"
                >
                  {portalLoading ? "Opening…" : "Manage subscription"}
                </button>
              </div>
              {portalError && <FormMessage ok={false}>{portalError}</FormMessage>}

              <div className="mt-6">
                <Panel title="Plan details">
                  <dl className="divide-y divide-slate-100 text-sm">
                    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                      <dt className="text-slate-600">Plan</dt>
                      <dd className="font-semibold text-slate-900">{membership.planName}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                      <dt className="text-slate-600">Price</dt>
                      <dd className="font-semibold tabular-nums text-slate-900">
                        {formatPrice(membership.amount, membership.interval)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                      <dt className="text-slate-600">Status</dt>
                      <dd className="flex flex-wrap justify-end gap-2">
                        <StatusChip tone={STATUS_TONE[membership.status] ?? "neutral"}>
                          {STATUS_LABEL[membership.status] ?? membership.status}
                        </StatusChip>
                        {membership.cancelAtPeriodEnd && <StatusChip tone="watch">Set to end</StatusChip>}
                      </dd>
                    </div>
                  </dl>
                </Panel>

                {notes.length > 0 && (
                  <Panel title="Needs your attention">
                    <ul className="divide-y divide-slate-100">
                      {notes.map((n) => (
                        <li key={n.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                          <StatusChip tone={n.tone}>{n.tone === "action" ? "Act now" : "Keep an eye on"}</StatusChip>
                          <p className="min-w-0 flex-1 text-sm text-slate-800">{n.text}</p>
                          {n.action === "portal" ? (
                            <button
                              type="button"
                              onClick={openPortal}
                              disabled={portalLoading}
                              className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy-dark disabled:opacity-60"
                            >
                              {n.actionLabel}
                            </button>
                          ) : (
                            <Link
                              href={n.action}
                              className="text-sm font-semibold text-navy underline underline-offset-2 hover:text-navy-dark"
                            >
                              {n.actionLabel}
                            </Link>
                          )}
                        </li>
                      ))}
                    </ul>
                  </Panel>
                )}

                <p className="text-center text-xs text-ink-soft">
                  Update your payment method, download invoices, or cancel. Stripe handles all of it securely.
                </p>
              </div>
            </>
          ) : (
            <div className="mt-8 rounded-2xl border border-dashed border-navy/20 bg-white p-8 text-center">
              <svg aria-hidden="true" viewBox="0 0 48 48" className="mx-auto h-12 w-12 text-navy/40" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="6" y="12" width="36" height="24" rx="4" />
                <path d="M6 20h36" />
                <path d="M12 30h10" strokeLinecap="round" />
              </svg>
              <p className="mt-4 text-sm text-ink-soft">You don&apos;t have an active membership.</p>
              <Link
                href="/join"
                className="mt-4 inline-flex items-center justify-center rounded-xl bg-navy px-6 py-2.5 text-sm font-bold text-white no-underline hover:bg-navy-dark"
              >
                See membership options
              </Link>
            </div>
          )}

          {hasStripeCustomer && !membership && (
            <div className="mt-4 text-center">
              <button
                onClick={openPortal}
                disabled={portalLoading}
                className="text-sm text-ink-soft underline hover:text-navy disabled:opacity-60"
              >
                {portalLoading ? "Opening…" : "View past invoices"}
              </button>
              {portalError && <FormMessage ok={false}>{portalError}</FormMessage>}
            </div>
          )}
        </div>
      </section>
    </>
  );
};

BillingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;
export default BillingPage;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) {
    return { redirect: { destination: "/signin?callbackUrl=/account/billing", permanent: false } };
  }

  const user = await db.user.findUnique({
    where: { id: session.user.id },
    select: { stripeCustomerId: true },
  });

  const membershipDb = db as never as MembershipDb;
  const raw = await membershipDb.userMembership.findUnique({
    where: { userId: session.user.id } as unknown as Record<string, unknown>,
    include: { price: { include: { product: { select: { name: true } } } } } as unknown as Record<string, unknown>,
  } as unknown as Record<string, unknown>);

  const membership: MembershipInfo | null = raw
    ? {
        status: raw.status,
        currentPeriodEnd: raw.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: raw.cancelAtPeriodEnd,
        trialEnd: raw.trialEnd?.toISOString() ?? null,
        planName: raw.price.product.name,
        interval: raw.price.interval,
        amount: raw.price.amount,
      }
    : null;

  return {
    props: {
      membership,
      hasStripeCustomer: !!user?.stripeCustomerId,
      checkoutSuccess: ctx.query.checkout === "success",
      loadedAt: new Date().toISOString(),
    },
  };
};

