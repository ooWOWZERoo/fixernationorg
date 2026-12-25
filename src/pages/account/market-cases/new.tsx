import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { apiRequest, fmtCents } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { sellerCard, sellerHelp, sellerInput, sellerLabel, sellerPrimaryBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { STATEMENT, type CaseKind } from "@/lib/market/case-core";
import { KIND_TEXT, buyerCasePath } from "@/lib/market/case-text";
import { loadCaseForm, type CaseForm } from "@/lib/market/case-views";
import { marketGate } from "@/lib/market/gate";
import { buyerOrderPath } from "@/lib/market/order-text";
import { parseDollarsToCents } from "@/lib/market/terms-form";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  form: CaseForm;
  startLineId: string;
}

const dollars = (cents: number) => (cents / 100).toFixed(2);

const NewCasePage: NextPageWithLayout<Props> = ({ form, startLineId }) => {
  const router = useRouter();
  const [lineId, setLineId] = useState(startLineId);
  const [kind, setKind] = useState<CaseKind | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [amount, setAmount] = useState<string | null>(null);
  const [statement, setStatement] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const line = form.lines.find((l) => l.id === lineId) ?? form.lines[0];
  const option = line.kinds.find((k) => k.kind === kind && !k.problem) ?? null;
  const limits = option?.amounts[quantity - 1] ?? null;
  const shownAmount = amount ?? (limits ? dollars(limits.usual) : "");

  function pickLine(id: string) {
    setLineId(id);
    setKind(null);
    setQuantity(1);
    setAmount(null);
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!option || !limits) return setError("Choose what's wrong first.");
    const cents = parseDollarsToCents(shownAmount);
    if (!cents || cents > limits.most) return setError("Enter an amount up to " + fmtCents(limits.most) + ".");
    if (statement.trim().length < STATEMENT.min) return setError("Tell the seller a bit more about what happened.");
    setBusy(true);
    setError(null);
    const res = await apiRequest<{ id: string }>("/api/market/cases", { method: "POST", body: { lineId: line.id, kind: option.kind, quantity, statement, requestedCents: cents } });
    if (res.ok) await router.push(buyerCasePath(res.data.id));
    else setError(res.error);
    setBusy(false);
  }

  return (
    <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
      <Head>
        <title>Return or report a problem | Fixer Nation</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <AccountNav />
      <div className="mx-auto max-w-3xl">
        <p className="mt-6 text-sm"><Link href={buyerOrderPath(form.orderId)} className="font-semibold text-navy underline underline-offset-2">Back to your order</Link></p>
        <h1 className="mt-4 font-display text-3xl font-normal text-navy">Return or report a problem</h1>
        <p className="mt-2 text-ink">
          This goes to the seller first.{form.sellerResponseHours !== null && " They have " + form.sellerResponseHours + (form.sellerResponseHours === 1 ? " hour" : " hours") + " to answer, and if they don't, our team takes over."}
        </p>
        {form.protection && <p className="mt-2 text-sm"><Link href="/market/protection" className="font-semibold text-navy underline underline-offset-2">Read about buyer protection</Link></p>}

        <form onSubmit={submit} className={sellerCard + " mt-6 space-y-6"} data-testid="new-case-form">
          {form.lines.length > 1 ? (
            <label className="block"><span className={sellerLabel}>Which item?</span>
              <select className={sellerInput} value={line.id} onChange={(e) => pickLine(e.target.value)} disabled={busy}>
                {form.lines.map((l) => <option key={l.id} value={l.id}>{l.quantity} x {l.title}, from {l.shop}</option>)}
              </select>
            </label>
          ) : <p className="font-bold text-navy">{line.quantity} x {line.title}, from {line.shop}</p>}

          {line.openCaseId && <p className="text-sm text-ink">You already have an open case for this item. <Link href={buyerCasePath(line.openCaseId)} className="font-semibold text-navy underline underline-offset-2">Open it</Link></p>}

          <fieldset disabled={busy} className="space-y-3">
            <legend className={sellerLabel}>What&apos;s wrong?</legend>
            {line.kinds.map((k) => (
              <label key={k.kind} className={"flex gap-3 rounded-xl border p-3 " + (k.problem ? "border-navy/10 bg-slate-50" : kind === k.kind ? "cursor-pointer border-navy bg-cream-panel" : "cursor-pointer border-navy/10")}>
                <input type="radio" name="kind" className="mt-1" disabled={k.problem !== null} checked={kind === k.kind} onChange={() => { setKind(k.kind); setAmount(null); setError(null); }} />
                <span>
                  <span className="block font-semibold text-navy">{KIND_TEXT[k.kind].label}</span>
                  <span className="block text-sm text-ink-soft">{k.problem ?? KIND_TEXT[k.kind].help}</span>
                </span>
              </label>
            ))}
          </fieldset>

          {option && limits && (
            <>
              {line.quantity > 1 && (
                <label className="block"><span className={sellerLabel}>How many?</span>
                  <select className={sellerInput} value={quantity} onChange={(e) => { setQuantity(Number(e.target.value)); setAmount(null); }} disabled={busy}>
                    {option.amounts.map((_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                  </select>
                </label>
              )}
              <label className="block"><span className={sellerLabel}>How much are you asking for, before tax ($)?</span>
                <input className={sellerInput} inputMode="decimal" value={shownAmount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
                <span className={sellerHelp + " block"}>Up to {fmtCents(limits.most)}. Any tax you paid on it is worked out separately.</span>
              </label>
              <label className="block"><span className={sellerLabel}>What happened?</span>
                <textarea className={sellerInput} rows={6} maxLength={STATEMENT.max} value={statement} onChange={(e) => setStatement(e.target.value)} disabled={busy} />
                <span className={sellerHelp + " block"}>The seller and our team can read this. You can&apos;t change it later, but you can add messages.</span>
              </label>
            </>
          )}
          <div>
            <button type="submit" className={sellerPrimaryBtn} disabled={busy || !option}>{busy ? "Sending..." : "Send to the seller"}</button>
            <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
          </div>
        </form>
      </div>
    </section>
  );
};

NewCasePage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 64) : "");

export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  const gate = await marketGate(ctx);
  if (gate) return gate;
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  if (!session?.user?.id) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  const orderId = text(ctx.query.order);
  // A case is always about something on an order, so without one the place to start is the list.
  if (!orderId) return { redirect: { destination: "/account/market-orders", permanent: false } };
  const form = await loadCaseForm(orderId, session.user.id);
  if (!form) return { notFound: true };
  const asked = text(ctx.query.line);
  return { props: { form, startLineId: form.lines.some((l) => l.id === asked) ? asked : form.lines[0].id } };
};

export default NewCasePage;
