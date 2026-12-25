import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest, DraftBadge, fmtDate } from "@/components/admin/market/ui";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerPrimaryBtn, sellerQuietBtn, withSeller } from "@/components/market/seller-ui";
import { db } from "@/lib/db";
import { latestSellerAgreement } from "@/lib/market/documents";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { agreementState, type AgreementState } from "@/lib/market/onboarding";
import { CHOOSE_FIRST, loadSellerPage } from "@/lib/market/seller-page";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  isTest: boolean;
  sellerId: string;
  sellerName: string;
  canSign: boolean;
  isOwner: boolean;
  state: AgreementState;
  signedAt: string | null;
  doc: { id: string; version: number; title: string; body: string; bodyHash: string; draft: boolean } | null;
}

const AgreementPage: NextPageWithLayout<Props> = ({ isTest, sellerId, sellerName, canSign, isOwner, state, signedAt, doc }) => {
  const router = useRouter();
  const [typedName, setTypedName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sign(e: React.FormEvent) {
    e.preventDefault();
    if (!doc) return;
    setBusy(true);
    setError(null);
    const res = await apiRequest(withSeller("/api/market/seller/agreement", sellerId), {
      method: "POST",
      body: { documentId: doc.id, bodyHash: doc.bodyHash, typedName: typedName.trim(), agreed },
    });
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    else setError(res.error);
    setBusy(false);
  }

  return (
    <SellerShell title="Seller agreement" tab="Seller agreement" isTest={isTest}>
      <div className="mx-auto mt-6 max-w-3xl space-y-6">
        <Link href={withSeller("/account/seller", sellerId)} className="text-sm font-semibold text-navy underline">Back to {sellerName}</Link>
        {!doc && (
          <div className={sellerCard}>
            <p className="font-bold text-navy">There&apos;s nothing to sign yet</p>
            <p className="mt-1 text-sm text-ink-soft">The seller agreement hasn&apos;t been published. Check back later.</p>
          </div>
        )}
        {doc && (
          <article className={sellerCard} aria-labelledby="doc-title">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip tone="neutral">{`Version ${doc.version}`}</StatusChip>
              {doc.draft && <DraftBadge />}
            </div>
            <h2 id="doc-title" className="mt-3 font-display text-2xl font-normal text-navy">{doc.title}</h2>
            {doc.draft && <p className="mt-2 text-sm font-semibold text-amber-900">This text is a draft. A lawyer hasn&apos;t reviewed it.</p>}
            <div tabIndex={0} role="region" aria-label="Agreement text" className="mt-4 max-h-[60vh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-navy/10 bg-white p-4 text-sm leading-relaxed text-ink">{doc.body}</div>
          </article>
        )}
        {doc && state === "signed" && (
          <div className={sellerCard} role="status">
            <StatusChip tone="ok">Signed</StatusChip>
            <p className="mt-2 text-sm text-ink">
              {signedAt ? `You signed version ${doc.version} on ${fmtDate(signedAt)}.` : `Version ${doc.version} is signed for this shop.`}
            </p>
            <Link href={withSeller("/account/seller", sellerId)} className={`mt-4 ${sellerQuietBtn}`}>Back to setup</Link>
          </div>
        )}
        {doc && state !== "signed" && canSign && (
          <form onSubmit={sign} className={sellerCard} aria-labelledby="sign-title">
            <h2 id="sign-title" className="font-display text-xl font-normal text-navy">Sign for {sellerName}</h2>
            {state === "new_version" && <p className="mt-1 text-sm text-ink-soft">This version replaced the one you signed before.</p>}
            <fieldset disabled={busy} className="mt-4 space-y-4">
              <div>
                <label htmlFor="typed-name" className="mb-1 block text-sm font-bold text-navy">Your full name</label>
                <input id="typed-name" required minLength={2} maxLength={120} autoComplete="name" value={typedName} onChange={(e) => setTypedName(e.target.value)} aria-describedby="typed-name-help" className="w-full rounded-lg border border-navy/20 px-3 py-2 text-sm text-ink" />
                <p id="typed-name-help" className="mt-1 text-xs text-ink-soft">Typing your name counts as your signature. We also save the time, your IP address and your browser type.</p>
              </div>
              <label className="flex items-start gap-3 text-sm text-ink">
                <input type="checkbox" required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 h-4 w-4" />
                <span>I&apos;ve read version {doc.version} of the seller agreement and I agree to it.</span>
              </label>
            </fieldset>
            {error && <FormMessage ok={false}>{error}</FormMessage>}
            <button type="submit" disabled={busy || !agreed || typedName.trim().length < 2} className={`mt-5 ${sellerPrimaryBtn}`}>{busy ? "Signing..." : "Sign the agreement"}</button>
          </form>
        )}
        {doc && state !== "signed" && !canSign && (
          <p className={`${sellerCard} text-sm text-ink`}>{isOwner ? "This seller account isn't open, so the agreement can't be signed right now." : "Only the shop's owner can sign this."}</p>
        )}
      </div>
    </SellerShell>
  );
};

AgreementPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadSellerPage(ctx);
  if ("stop" in r) return r.stop;
  if ("choose" in r) return CHOOSE_FIRST;
  const { seller } = r;
  const doc = await latestSellerAgreement();
  const mine = doc && (await db.marketDocumentAcceptance.findUnique({
    where: { documentId_userId_sellerId: { documentId: doc.id, userId: r.userId, sellerId: seller.id } },
    select: { acceptedAt: true },
  }));
  const isOwner = r.role === "OWNER";
  return {
    props: {
      isTest: seller.isTest,
      sellerId: seller.id,
      sellerName: seller.displayName,
      isOwner,
      canSign: isOwner && (seller.status === "DRAFT" || seller.status === "ACTIVE"),
      state: agreementState(seller.agreementAcceptedVersion, doc?.version ?? null),
      signedAt: mine?.acceptedAt.toISOString() ?? null,
      doc: doc && { id: doc.id, version: doc.version, title: doc.title, body: doc.body, bodyHash: doc.bodyHash, draft: isDraftLabelled(doc.body) },
    },
  };
};

export default AgreementPage;
