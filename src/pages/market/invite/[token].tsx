import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { signOut } from "next-auth/react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { isMarketEnabled } from "@/lib/market/flags";
import { viewInvite, type InviteView } from "@/lib/market/invites";
import type { NextPageWithLayout } from "@/types/next";

type Props = { token: string; view: InviteView; portalOpen: boolean };

const HEADINGS: Record<InviteView["state"], string> = {
  invalid: "This link isn't valid",
  expired: "This invitation has expired",
  revoked: "This invitation was withdrawn",
  used: "This invitation has been used",
  finish_password: "One step left",
  wrong_account: "This invitation is for someone else",
  sign_in: "Sign in to accept",
  owns_seller: "You already have a shop",
  ready: "You're invited to sell on Fixer Market",
};

const contact = <Link href="/contact" className={sellerQuietBtn}>Contact us</Link>;

const InvitePage: NextPageWithLayout<Props> = ({ token, view, portalOpen }) => (
  <section className="mx-auto w-full max-w-xl px-4 py-12 sm:px-6">
    <Head>
      <title>Seller invitation | Fixer Nation</title>
      <meta name="robots" content="noindex, nofollow" />
      {/* The address holds a one-time token, so other sites never see it. */}
      <meta name="referrer" content="same-origin" />
    </Head>
    <h1 className="font-display text-3xl font-normal text-navy">{HEADINGS[view.state]}</h1>
    <div className={`${sellerCard} mt-6`} data-testid={"invite-" + view.state}>
      <Body token={token} view={view} portalOpen={portalOpen} />
    </div>
  </section>
);

function Body({ token, view, portalOpen }: Props) {
  const text = "text-sm text-ink-soft";
  switch (view.state) {
    case "invalid":
      return <><p className={text}>Check that you copied the whole link from the email. If we sent you a newer one, use that instead, because the old link stops working.</p><div className="mt-4">{contact}</div></>;
    case "expired":
      return <><p className={text}>Invitations last 14 days. Ask us and we&apos;ll send you a new one.</p><div className="mt-4">{contact}</div></>;
    case "revoked":
      return <><p className={text}>We took this invitation back. If you think that&apos;s a mistake, get in touch.</p><div className="mt-4">{contact}</div></>;
    case "used":
      return <><p className={text}>Your seller account is already set up. Sign in to pick up where you left off.</p><Link href={portalOpen ? "/signin?callbackUrl=%2Faccount%2Fseller" : "/signin"} className={`mt-4 ${sellerPrimaryBtn}`}>Sign in</Link></>;
    case "owns_seller":
      return <><p className={text}>Each person can own one seller account, and you have yours.</p>{portalOpen && <Link href="/account/seller" className={`mt-4 ${sellerPrimaryBtn}`}>Go to your seller page</Link>}</>;
    case "sign_in":
      return <><p className={text}>There&apos;s already a Fixer Nation account for <strong className="break-all text-ink">{view.email}</strong>. Sign in with it, and you&apos;ll come straight back here.</p><Link href={"/signin?callbackUrl=" + encodeURIComponent("/market/invite/" + token)} className={`mt-4 ${sellerPrimaryBtn}`}>Sign in</Link></>;
    case "wrong_account":
      return (
        <>
          <p className={text}>It was sent to <strong className="break-all text-ink">{view.email}</strong>{view.signedInAs && <>, but you&apos;re signed in as <strong className="break-all text-ink">{view.signedInAs}</strong></>}. Sign out first, then open it again.</p>
          <button type="button" className={`mt-4 ${sellerPrimaryBtn}`} onClick={() => void signOut({ callbackUrl: window.location.href })}>Sign out and continue</button>
        </>
      );
    default:
      return <Accept token={token} view={view} portalOpen={portalOpen} />;
  }
}

function Accept({ token, view, portalOpen }: { token: string; view: Extract<InviteView, { state: "ready" | "finish_password" }>; portalOpen: boolean }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finishing = view.state === "finish_password";
  const askName = view.state === "ready" && view.newAccount;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ next: string }>("/api/market/invite/accept", { method: "POST", body: { token, ...(askName ? { name: name.trim() } : {}) } });
    if (res.ok) {
      await router.push(res.data.next);
      return;
    }
    setBusy(false);
    setError(res.error);
  }

  return (
    <form onSubmit={submit} aria-label="Accept the invitation">
      {view.state === "ready" ? (
        <p className="text-sm text-ink-soft">Your shop will be called <strong className="text-ink">{view.displayName}</strong>.{view.newAccount && " First we'll make you a Fixer Nation account, then you'll choose a password."}</p>
      ) : (
        <p className="text-sm text-ink-soft">Your account is made, but it still needs a password. Choose one and you can sign in.</p>
      )}
      <dl className="mt-4 text-sm">
        <dt className="font-bold text-navy">{askName ? "You'll sign in with" : "Your account"}</dt>
        <dd className="mt-1 break-all text-ink">{view.email}</dd>
      </dl>
      {askName && (
        <div className="mt-4">
          <label htmlFor="invite-name" className={sellerLabel}>Your name</label>
          <input id="invite-name" required minLength={2} maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-describedby="invite-name-help" className={sellerInput} />
          <p id="invite-name-help" className={sellerHelp}>Your own name, not the shop&apos;s.</p>
        </div>
      )}
      {!portalOpen && <p className="mt-4 text-sm text-ink">Fixer Market isn&apos;t open yet. You can accept now, and your seller page will be there once it opens.</p>}
      {error && <FormMessage ok={false}>{error}</FormMessage>}
      <button type="submit" disabled={busy} className={`mt-5 ${sellerPrimaryBtn}`}>
        {busy ? "One moment..." : finishing || askName ? (finishing ? "Choose a password" : "Accept and choose a password") : "Accept the invitation"}
      </button>
    </form>
  );
}

InvitePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// No marketplace gate here on purpose: a valid link works while the marketplace
// is off. The seller pages still follow the switch. See invites.ts.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const token = String(ctx.params?.token ?? "");
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const visitor = session?.user?.id ? { id: session.user.id, email: session.user.email ?? null } : null;
  const [view, portalOpen] = await Promise.all([viewInvite(token, visitor), isMarketEnabled()]);
  if (view.state === "invalid") ctx.res.statusCode = 404;
  if (view.state === "expired" || view.state === "revoked") ctx.res.statusCode = 410;
  return { props: { token, view, portalOpen } };
};

export default InvitePage;
