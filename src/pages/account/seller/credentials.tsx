import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage, StatusChip, type Tone } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SellerShell, sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn, sellerUrl } from "@/components/market/seller-ui";
import { CHECKING_CLOSED, KIND_LABEL, type CredentialKind } from "@/lib/market/credential-rules";
import { applicationHints, listSellerCredentials, loadCredentialPolicy, type CredentialView } from "@/lib/market/credentials";
import { loadListingsPage } from "@/lib/market/seller-listing-page";
import { US_STATES } from "@/lib/us-states";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  sellerId: string;
  isTest: boolean;
  isOwner: boolean;
  open: boolean;
  kinds: CredentialKind[];
  needExpiry: boolean;
  credentials: CredentialView[];
  hints: { licenseLast4: string | null; insuranceCarrier: string | null; insuranceExpiry: string | null };
}

const CHIP: Record<string, { tone: Tone; text: string }> = {
  SUBMITTED: { tone: "watch", text: "Waiting for a check" },
  VERIFIED: { tone: "ok", text: "Checked" },
  REJECTED: { tone: "action", text: "We couldn't check it" },
  EXPIRED: { tone: "neutral", text: "Expired" },
  REVOKED: { tone: "action", text: "Badge taken off" },
};

function dayText(day: string): string {
  return new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const CredentialsPage: NextPageWithLayout<Props> = ({ sellerId, isTest, isOwner, open, kinds, needExpiry, credentials, hints }) => {
  const router = useRouter();
  const [kind, setKind] = useState<CredentialKind>(kinds[0] ?? "LICENSE");
  const [issuer, setIssuer] = useState(kinds[0] === "INSURANCE" ? hints.insuranceCarrier ?? "" : "");
  const [last4, setLast4] = useState(kinds[0] === "LICENSE" ? hints.licenseLast4 ?? "" : "");
  const [state, setState] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    const res = await apiRequest(sellerUrl("/api/market/seller/credentials", sellerId), {
      method: "POST",
      body: { kind, issuer: issuer.trim(), referenceLast4: last4.trim() || undefined, jurisdiction: kind === "LICENSE" ? state : undefined, expiresOn: expiresOn || undefined },
    });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    setMessage({ ok: true, text: "Got it. We'll check it with the issuer and let you know." });
    setIssuer("");
    setLast4("");
    setExpiresOn("");
    await router.replace(router.asPath, undefined, { scroll: false });
  }

  return (
    <SellerShell title="Credentials" tab="Credentials" isTest={isTest}>
      <div className="mx-auto mt-6 max-w-3xl space-y-6">
        <p className="text-sm text-ink-soft">
          Send us your license or insurance and we'll check it with whoever issued it. Once it's checked, a badge shows on your shop page and your service listings until it runs out. Some categories won't let you list until a license is on file.
        </p>

        {!open ? (
          <div className={sellerCard} data-testid="credentials-closed">
            <p className="font-bold text-navy">Credential checking isn't open yet</p>
            <p className="mt-1 text-sm text-ink-soft">{CHECKING_CLOSED} The form shows up here once it's open.</p>
          </div>
        ) : !isOwner ? (
          <div className={sellerCard}>
            <p className="font-bold text-navy">Only the shop owner can send one</p>
            <p className="mt-1 text-sm text-ink-soft">You can see what's been sent below.</p>
          </div>
        ) : (
          <section className={sellerCard} aria-labelledby="send-cred">
            <h2 id="send-cred" className="mb-4 font-display text-xl font-normal text-navy">Send a license or insurance</h2>
            <form onSubmit={send} noValidate aria-label="Send a credential" data-testid="credential-form">
              <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
                <legend className="sr-only">Credential details</legend>
                <div>
                  <label htmlFor="cred-kind" className={sellerLabel}>What is it?</label>
                  <select id="cred-kind" value={kind} onChange={(e) => setKind(e.target.value as CredentialKind)} className={sellerInput}>
                    {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="cred-issuer" className={sellerLabel}>Who issued it?</label>
                  <input id="cred-issuer" value={issuer} maxLength={120} onChange={(e) => setIssuer(e.target.value)} placeholder={kind === "LICENSE" ? "Texas Department of Licensing" : "The insurance company"} className={sellerInput} />
                </div>
                <div>
                  <label htmlFor="cred-last4" className={sellerLabel}>Last four characters of the number</label>
                  <input id="cred-last4" value={last4} maxLength={4} onChange={(e) => setLast4(e.target.value)} autoComplete="off" className={sellerInput} />
                  <p className={sellerHelp}>We keep only these four. Please don't send the full number.</p>
                </div>
                {kind === "LICENSE" && (
                  <div>
                    <label htmlFor="cred-state" className={sellerLabel}>State it's for</label>
                    <select id="cred-state" value={state} onChange={(e) => setState(e.target.value)} className={sellerInput}>
                      <option value="">Choose a state</option>
                      {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <p className={sellerHelp}>A license counts only in its own state.</p>
                  </div>
                )}
                <div>
                  <label htmlFor="cred-exp" className={sellerLabel}>Runs out on {needExpiry ? "" : "(if you know)"}</label>
                  <input id="cred-exp" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} className={sellerInput} />
                  <p className={sellerHelp}>{needExpiry ? "Use the date the issuer shows." : "We'll confirm the date when we check it."}</p>
                </div>
              </fieldset>
              {(hints.licenseLast4 || hints.insuranceCarrier || hints.insuranceExpiry) && (
                <p className={sellerHelp} data-testid="credential-hints">
                  From your application, not checked yet:{" "}
                  {[hints.licenseLast4 ? "a license ending in " + hints.licenseLast4 : null, hints.insuranceCarrier ? "insurance with " + hints.insuranceCarrier : null, hints.insuranceExpiry ? "ending " + hints.insuranceExpiry : null].filter(Boolean).join(", ")}.
                </p>
              )}
              <div className="mt-4">
                <button type="submit" disabled={busy} className={sellerPrimaryBtn}>{busy ? "Sending..." : "Send for a check"}</button>
              </div>
              {message && <FormMessage ok={message.ok}>{message.text}</FormMessage>}
            </form>
          </section>
        )}

        {credentials.length > 0 && (
          <section aria-labelledby="your-creds">
            <h2 id="your-creds" className="mb-3 font-display text-xl font-normal text-navy">What you've sent</h2>
            <ul className="space-y-3">
              {credentials.map((c) => (
                <li key={c.id} className={sellerCard} data-testid="credential-item">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold text-navy">{KIND_LABEL[c.kind]}{c.jurisdiction ? ", " + c.jurisdiction : ""}</p>
                    <StatusChip tone={CHIP[c.status].tone}>{CHIP[c.status].text}</StatusChip>
                  </div>
                  <p className="mt-1 text-sm text-ink">{c.issuer}{c.referenceLast4 ? ", ending in " + c.referenceLast4 : ""}</p>
                  {c.expiresOn && <p className="mt-1 text-sm text-ink-soft">{c.status === "EXPIRED" ? "Ran out on " : "Good through "}{dayText(c.expiresOn)}</p>}
                  {c.decisionNote && <p className="mt-2 whitespace-pre-line text-sm text-ink">{c.decisionNote}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </SellerShell>
  );
};

CredentialsPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  const r = await loadListingsPage(ctx);
  if ("stop" in r) return r.stop;
  const isOwner = r.role === "OWNER";
  // The hints come from the owner's own application, so nobody else on the team gets them.
  const [credentials, policy, hints] = await Promise.all([listSellerCredentials(r.seller.id, r.seller.timezone), loadCredentialPolicy(), isOwner ? applicationHints(r.seller.ownerUserId) : { licenseLast4: null, insuranceCarrier: null, insuranceExpiry: null }]);
  return {
    props: {
      sellerId: r.seller.id, isTest: r.seller.isTest, isOwner, open: policy.open, kinds: policy.open ? policy.kinds : [],
      needExpiry: policy.open && policy.expiryRule === "issuer_date_required", credentials, hints,
    },
  };
};

export default CredentialsPage;
