import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest, DraftBadge, fmtDateTime } from "@/components/admin/market/ui";
import { FormMessage, RingHeroCard, StatusChip, type Tone } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { ConnectChip, SellerShell, StartConnectButton, sellerCard, sellerPrimaryBtn, sellerQuietBtn, withSeller } from "@/components/market/seller-ui";
import { isSimulatedGateway } from "@/lib/market/connect";
import { latestSellerAgreement } from "@/lib/market/documents";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { agreementState, connectView, readyToList, type AgreementState, type ConnectView } from "@/lib/market/onboarding";
import { loadSellerPage, type SellerChoice } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Home {
  id: string;
  name: string;
  status: "DRAFT" | "ACTIVE" | "SUSPENDED" | "CLOSED";
  isOwner: boolean;
  agreement: { state: AgreementState; version: number | null; signedVersion: number | null; draft: boolean };
  connect: ConnectView;
  simulatedMode: boolean;
  ready: boolean;
}
type Props = { choose: SellerChoice[] } | { home: Home };

const STATUS: Record<Home["status"], { tone: Tone; text: string }> = {
  DRAFT: { tone: "watch", text: "Waiting for approval" },
  ACTIVE: { tone: "ok", text: "Active" },
  SUSPENDED: { tone: "action", text: "Suspended" },
  CLOSED: { tone: "neutral", text: "Closed" },
};

const AGREEMENT: Record<AgreementState, { tone: Tone; text: string }> = {
  none_published: { tone: "neutral", text: "Not available yet" },
  to_sign: { tone: "watch", text: "Needs a signature" },
  new_version: { tone: "watch", text: "New version to sign" },
  signed: { tone: "ok", text: "Signed" },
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

function SellerHome({ home }: { home: Home }) {
  const { agreement, connect } = home;
  const open = home.status === "DRAFT" || home.status === "ACTIVE";
  const done = [agreement.state === "signed", connect.state === "ready", home.ready].filter(Boolean).length;
  const next = !open
    ? home.status === "SUSPENDED" ? "Your seller account is suspended, so setup is on hold. Contact us if you have questions." : "This seller account is closed."
    : agreement.state !== "signed" ? (agreement.state === "none_published" ? "The seller agreement isn't published yet. We'll need your signature once it is." : "Next up: read and sign the seller agreement.")
    : connect.state !== "ready" ? "Next up: finish Stripe setup so you can be paid."
    : home.status === "DRAFT" ? "Your part is done. We still need to approve your account."
    : "You're set up. Add your first listing.";

  return (
    <SellerShell title={home.name} tab="Seller home">
      <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="seller-status">
        <StatusChip tone={STATUS[home.status].tone}>{STATUS[home.status].text}</StatusChip>
      </div>
      <div className="mt-6">
        <RingHeroCard eyebrow="Getting ready to sell" title={home.ready ? "You're ready to list" : `${done} of 3 steps done`} line={next} ring={{ value: done, total: 3, label: "steps done" }} />
      </div>

      <h2 className="mt-8 font-display text-2xl font-normal text-navy">Your setup</h2>
      <ol className="mt-4 space-y-4" aria-label="Setup steps">
        <li className={sellerCard}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold text-navy">1. Seller agreement</h3>
            <span className="flex flex-wrap items-center gap-2">
              {agreement.draft && <DraftBadge />}
              <StatusChip tone={AGREEMENT[agreement.state].tone}>{AGREEMENT[agreement.state].text}</StatusChip>
            </span>
          </div>
          <p className="mt-2 text-sm text-ink-soft">
            {agreement.state === "signed" ? `Version ${agreement.version} is signed.`
              : agreement.state === "new_version" ? `You signed version ${agreement.signedVersion}. Version ${agreement.version} replaced it and needs a new signature.`
              : agreement.state === "none_published" ? "There's nothing to sign yet."
              : home.isOwner ? "Read it through, then sign with your full name." : "The shop's owner needs to sign this. You can read it."}
          </p>
          {open && agreement.state !== "none_published" && (
            <Link href={withSeller("/account/seller/agreement", home.id)} className={`mt-4 ${agreement.state === "signed" || !home.isOwner ? sellerQuietBtn : sellerPrimaryBtn}`}>
              {agreement.state === "signed" || !home.isOwner ? "Read the agreement" : "Read and sign"}
            </Link>
          )}
        </li>
        <ConnectStep home={home} open={open} />
        <li className={sellerCard}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold text-navy">3. Ready to list</h3>
            {home.ready ? <StatusChip tone="ok">Ready</StatusChip> : <StatusChip tone="neutral">Not yet</StatusChip>}
          </div>
          <p className="mt-2 text-sm text-ink-soft">
            {home.ready ? "Everything we need is in place. You can add listings and send them for review." : "This turns on once the agreement is signed, Stripe is ready and your account is approved."}
          </p>
          {home.status === "ACTIVE" && (
            <Link href={withSeller("/account/seller/listings", home.id)} className={`mt-4 ${home.ready ? sellerPrimaryBtn : sellerQuietBtn}`}>{home.ready ? "Add listings" : "See your listings"}</Link>
          )}
        </li>
      </ol>

      <h2 className="mt-8 font-display text-2xl font-normal text-navy">Sales</h2>
      <div className={`${sellerCard} mt-4`}>
        <p className="font-bold text-navy">No sales yet</p>
        <p className="mt-1 text-sm text-ink-soft">Your orders and earnings will show up here once your shop opens.</p>
      </div>
    </SellerShell>
  );
}

function ConnectStep({ home, open }: { home: Home; open: boolean }) {
  const router = useRouter();
  const { connect } = home;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function check() {
    setBusy(true);
    setMessage(null);
    const res = await apiRequest(withSeller("/api/market/seller/connect/status", home.id));
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    setBusy(false);
    setMessage(res.ok ? { ok: true, text: "Checked with Stripe." } : { ok: false, text: res.error });
  }

  // A simulated account can't be used once simulated mode is off, so the owner starts again with a real one.
  const restart = connect.simulated && !home.simulatedMode;
  return (
    <li className={sellerCard}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-navy">2. Getting paid</h3>
        <ConnectChip state={connect.state} simulated={connect.simulated} />
      </div>
      <p className="mt-2 text-sm text-ink-soft">
        {connect.state === "ready" ? "Stripe has what it needs to pay you."
          : connect.state === "in_review" ? "Stripe has your details and is checking them. Come back later and check again."
          : "We pay sellers through Stripe. Your bank and ID details go straight to Stripe, and we never see them."}
      </p>
      {connect.needs.length > 0 && (
        <div className="mt-3 text-sm text-ink">
          <p className="font-semibold">Stripe is asking for:</p>
          <ul className="mt-1 list-disc pl-5">{connect.needs.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      {restart && <p className="mt-3 text-sm text-ink">The account here was a simulated one for testing. You need a real Stripe account before you can be paid.</p>}
      {open && (
        <div className="mt-4 flex flex-wrap items-start gap-3">
          {home.isOwner && (connect.state !== "ready" || connect.needs.length > 0 || restart) && (
            <StartConnectButton sellerId={home.id} simulated={home.simulatedMode} label={connect.state === "not_started" || restart ? "Set up Stripe" : "Continue on Stripe"} />
          )}
          {connect.state !== "not_started" && <button type="button" onClick={check} disabled={busy} className={sellerQuietBtn}>{busy ? "Checking..." : "Check again"}</button>}
        </div>
      )}
      {!home.isOwner && connect.state !== "ready" && <p className="mt-3 text-sm text-ink-soft">Only the shop&apos;s owner can set up Stripe.</p>}
      {message && <FormMessage ok={message.ok}>{message.text}</FormMessage>}
      {connect.syncedAt && <p className="mt-3 text-xs text-ink-soft" suppressHydrationWarning>Last checked {fmtDateTime(connect.syncedAt)}</p>}
    </li>
  );
}

SellerPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return { props: { choose: r.choose } };
  const { seller } = r;
  const [doc, simulatedMode] = await Promise.all([latestSellerAgreement(), isSimulatedGateway()]);
  const agreement = agreementState(seller.agreementAcceptedVersion, doc?.version ?? null);
  const connect = connectView(seller);
  return {
    props: {
      home: {
        id: seller.id,
        name: seller.displayName,
        status: seller.status,
        isOwner: r.role === "OWNER",
        agreement: { state: agreement, version: doc?.version ?? null, signedVersion: seller.agreementAcceptedVersion, draft: doc ? isDraftLabelled(doc.body) : false },
        connect,
        simulatedMode,
        ready: readyToList({ status: seller.status, agreement, connect: connect.state }),
      },
    },
  };
};

export default SellerPage;
