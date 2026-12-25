import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest, DraftBadge, fmtCents, fmtDateTime, SimulatedBadge, When } from "@/components/admin/market/ui";
import { FormMessage, RingHeroCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ConnectChip, SellerShell, StartConnectButton, sellerCard, sellerPrimaryBtn, sellerQuietBtn, withSeller } from "@/components/market/seller-ui";
import { STEP_TITLES, isWaiting, nextStep, roleNote, stepAction, stepChip, stepText, type ChecklistStep } from "@/lib/market/checklist";
import { loadChecklist } from "@/lib/market/checklist-data";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { marketGate } from "@/lib/market/gate";
import { connectView, type ConnectView } from "@/lib/market/onboarding";
import { SELLER_HOLD_TEXT, sellerOrderPath } from "@/lib/market/order-text";
import { loadSellerHeldMoney, type SellerHeldMoney } from "@/lib/market/seller-money";
import { loadSalesSummary, type SalesSummary } from "@/lib/market/seller-orders";
import { loadSellerPage, type SellerChoice } from "@/lib/market/seller-page";
import type { SellerRoleName } from "@/lib/market/seller-rules";
import type { NextPageWithLayout } from "@/types/next";

interface Home {
  id: string;
  name: string;
  status: "DRAFT" | "ACTIVE" | "SUSPENDED" | "CLOSED";
  role: SellerRoleName;
  isTest: boolean;
  steps: ChecklistStep[];
  /** The published agreement is still marked as a draft. */
  draftAgreement: boolean;
  connect: ConnectView;
  simulatedMode: boolean;
  sales: SalesSummary;
  held: SellerHeldMoney;
}
type Props = { choose: SellerChoice[] } | { home: Home };

const STATUS: Record<Home["status"], { tone: Tone; text: string }> = {
  DRAFT: { tone: "watch", text: "Waiting for approval" },
  ACTIVE: { tone: "ok", text: "Active" },
  SUSPENDED: { tone: "action", text: "Suspended" },
  CLOSED: { tone: "neutral", text: "Closed" },
};

const SellerPage: NextPageWithLayout<Props> = (props) => ("choose" in props ? <Choose teams={props.choose} /> : <SellerHome home={props.home} />);

function Choose({ teams }: { teams: SellerChoice[] }) {
  return (
    <SellerShell title="Which shop?" tab="Seller">
      <p className="mt-2 text-sm text-ink-soft">You&apos;re on more than one seller team. Pick the one you want to work on.</p>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2">
        {teams.map((t) => (
          <li key={t.id}><Link href={withSeller("/account/seller", t.id)} className={`${sellerCard} block font-bold text-navy no-underline hover:border-navy/40`}>{t.displayName}</Link></li>
        ))}
      </ul>
    </SellerShell>
  );
}

function headline(home: Home): string {
  if (home.status === "SUSPENDED") return "Your seller account is suspended, so setup is on hold. Contact us if you have questions.";
  if (home.status === "CLOSED") return "This seller account is closed.";
  const next = nextStep(home.steps);
  return next ? stepText(next, "seller") : "You've finished setting up. Add more listings whenever you like.";
}

function SellerHome({ home }: { home: Home }) {
  const done = home.steps.filter((s) => s.done).length;
  const total = home.steps.length;

  return (
    <SellerShell title={home.name} tab="Seller home" isTest={home.isTest}>
      <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="seller-status">
        <StatusChip tone={STATUS[home.status].tone}>{STATUS[home.status].text}</StatusChip>
      </div>
      <div className="mt-6">
        <RingHeroCard eyebrow="Getting ready to sell" title={done === total ? "You're all set up" : `${done} of ${total} steps done`} line={headline(home)} ring={{ value: done, total, label: "steps done" }} />
      </div>

      <h2 className="mt-8 font-display text-2xl font-normal text-navy">Your setup</h2>
      <ol className="mt-4 space-y-4" aria-label="Setup steps">
        {home.steps.map((step, i) => <Step key={step.key} number={i + 1} step={step} home={home} />)}
      </ol>

      <h2 className="mt-8 font-display text-2xl font-normal text-navy">Sales</h2>
      <Sales home={home} />
      {home.held.rows.length > 0 && <HeldMoney held={home.held} />}
    </SellerShell>
  );
}

function Sales({ home }: { home: Home }) {
  const { sales } = home;
  if (sales.total === 0) {
    return (
      <div className={`${sellerCard} mt-4`} data-testid="no-sales">
        <p className="font-bold text-navy">No sales yet</p>
        <p className="mt-1 text-sm text-ink-soft">Your orders will show up here once your shop opens and someone buys.</p>
      </div>
    );
  }
  return (
    <div className={`${sellerCard} mt-4`} data-testid="sales">
      <p className="font-bold text-navy">{sales.toShip > 0 ? (sales.toShip === 1 ? "1 order is waiting to ship" : sales.toShip + " orders are waiting to ship") : "Nothing is waiting to ship"}</p>
      <p className="mt-1 text-sm text-ink-soft">
        {sales.onTheWay === 1 ? "1 order is on its way. " : sales.onTheWay > 1 ? sales.onTheWay + " orders are on their way. " : ""}
        {sales.total === 1 ? "You've had 1 order so far." : "You've had " + sales.total + " orders so far."}
      </p>
      <Link href={withSeller("/account/seller/orders", home.id)} className={`mt-4 ${sales.toShip > 0 ? sellerPrimaryBtn : sellerQuietBtn}`}>{sales.toShip > 0 ? "Ship your orders" : "See your orders"}</Link>
    </div>
  );
}

function HeldMoney({ held }: { held: SellerHeldMoney }) {
  return (
    <section className={`${sellerCard} mt-4`} aria-labelledby="held-title" data-testid="held-money">
      <h3 id="held-title" className="font-bold text-navy">Money we&apos;re keeping back</h3>
      {held.totals.map((t) => (
        <p key={String(t.simulated)} className="mt-1 text-sm text-ink-soft">
          {t.onHoldCents > 0 && fmtCents(t.onHoldCents) + " is on hold. "}
          {t.reserveCents > 0 && fmtCents(t.reserveCents) + " is in your reserve, in case of refunds or bank disputes. "}
          {t.simulated && <SimulatedBadge />}
        </p>
      ))}
      <ul className="mt-3 divide-y divide-navy/10">
        {held.rows.map((r) => (
          <li key={r.subOrderId} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
            <div className="min-w-0">
              <Link href={sellerOrderPath(r.subOrderId)} className="font-semibold text-navy underline underline-offset-2">{r.title}</Link> {r.simulated && <SimulatedBadge />}
              {r.onHoldCents > 0 && r.holds.map((h) => <p key={h} className="mt-1 text-ink-soft">{SELLER_HOLD_TEXT[h]} It can&apos;t be paid until that&apos;s settled.</p>)}
              {r.reserveCents > 0 && <p className="mt-1 text-ink-soft">Reserve, kept until <When value={r.releaseAt} />. It goes out with the first weekly payout after that.</p>}
            </div>
            <span className="font-bold tabular-nums text-ink">{fmtCents(r.onHoldCents + r.reserveCents)}</span>
          </li>
        ))}
      </ul>
      {held.more && <p className="mt-2 text-sm text-ink-soft">Only the first {held.rows.length} orders are listed. The totals cover all of them.</p>}
    </section>
  );
}

function Step({ number, step, home }: { number: number; step: ChecklistStep; home: Home }) {
  const current = nextStep(home.steps)?.key === step.key;
  const action = stepAction(step, { status: home.status, role: home.role });
  const note = roleNote(step, home.role);
  const tone: Tone = step.done ? "ok" : isWaiting(step.code) ? "neutral" : "watch";
  return (
    <li className={sellerCard} aria-current={current ? "step" : undefined} data-testid={"step-" + step.key}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-navy">{number}. {STEP_TITLES[step.key]}</h3>
        <span className="flex flex-wrap items-center gap-2">
          {step.key === "agreement" && home.draftAgreement && <DraftBadge />}
          <StatusChip tone={tone}>{stepChip(step)}</StatusChip>
        </span>
      </div>
      <p className="mt-2 text-sm text-ink-soft">{stepText(step, "seller")}{note && " " + note}</p>
      {step.key === "stripe" ? (
        <StripeDetails home={home} label={action?.kind === "stripe" ? action.label : null} />
      ) : action?.kind === "link" && (
        <Link href={withSeller(action.path, home.id)} className={`mt-4 ${current ? sellerPrimaryBtn : sellerQuietBtn}`}>{action.label}</Link>
      )}
    </li>
  );
}

function StripeDetails({ home, label }: { home: Home; label: string | null }) {
  const router = useRouter();
  const { connect } = home;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const open = home.status === "DRAFT" || home.status === "ACTIVE";

  async function check() {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest(withSeller("/api/market/seller/connect/status", home.id));
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    setBusy(false);
    setMessage(res.ok ? { ok: true, text: "Checked with Stripe." } : { ok: false, text: res.error });
  }

  // Stripe can ask for more after payouts are ready, so the owner can always answer.
  const startLabel = label ?? (home.role === "OWNER" && connect.needs.length > 0 ? "Continue on Stripe" : null);
  return (
    <>
      <div className="mt-3"><ConnectChip state={connect.state} simulated={connect.simulated} /></div>
      {connect.needs.length > 0 && (
        <div className="mt-3 text-sm text-ink">
          <p className="font-semibold">Stripe is asking for:</p>
          <ul className="mt-1 list-disc pl-5">{connect.needs.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {open && (
        <div className="mt-4 flex flex-wrap items-start gap-3">
          {startLabel && <StartConnectButton sellerId={home.id} simulated={home.simulatedMode} label={startLabel} />}
          {connect.state !== "not_started" && <button type="button" onClick={check} disabled={busy} className={sellerQuietBtn}>{busy ? "Checking..." : "Check again"}</button>}
        </div>
      )}
      {message && <FormMessage ok={message.ok}>{message.text}</FormMessage>}
      {connect.syncedAt && <p className="mt-3 text-xs text-ink-soft" suppressHydrationWarning>Last checked {fmtDateTime(connect.syncedAt)}</p>}
    </>
  );
}

SellerPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  // Sellers with orders keep this page when the marketplace is off, because the order emails link here.
  const r = await loadSellerPage(ctx, { existingRecords: true });
  if ("stop" in r) return r.stop;
  if ("choose" in r) {
    const gate = await marketGate(ctx);
    return gate ?? { props: { choose: r.choose } };
  }
  const { seller } = r;
  const sales = await loadSalesSummary(seller.id);
  if (sales.total === 0) {
    const gate = await marketGate(ctx);
    if (gate) return gate;
  }
  const [{ steps, agreement, simulatedMode }, held] = await Promise.all([loadChecklist(seller), loadSellerHeldMoney(seller.id)]);
  return {
    props: {
      home: {
        id: seller.id,
        name: seller.displayName,
        status: seller.status,
        role: r.role,
        isTest: seller.isTest,
        steps,
        draftAgreement: agreement ? isDraftLabelled(agreement.body) : false,
        connect: connectView(seller),
        simulatedMode,
        sales,
        held,
      },
    },
  };
};

export default SellerPage;
