// What we can do about a bank dispute: say which seller it's about, write the evidence, and send it or give up.
import { useState } from "react";
import { FormMessage } from "@/components/dashboard/parts";
import { ConfirmDialog, apiRequest, cardCls, dangerBtn, fmtCents, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn } from "@/components/admin/market/ui";
import type { AdminChargeback } from "@/lib/market/chargeback-views";
import { EVIDENCE_MAX_CHARS, FIELD_TEXT, FORM_FIELDS, evidenceLength } from "@/lib/market/evidence";
import type { DisputeEvidence } from "@/lib/market/gateway/types";
import { parseDollarsToCents } from "@/lib/market/terms-form";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const boxCls = `${inputCls} dark:bg-slate-900`;
type Result = { ok: boolean; text: string } | null;
interface Props { c: AdminChargeback; url: string; isSuper: boolean; reload: () => void }

export function Allocation({ c, url, isSuper, reload }: Props) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(c.parts.map((p) => [p.id, p.amountCents === null ? "" : (p.amountCents / 100).toFixed(2)])));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const cents = c.parts.map((p) => parseDollarsToCents(amounts[p.id] ?? ""));
  const sum = cents.reduce<number>((n, x) => n + (x ?? 0), 0);
  const ready = cents.every((x) => x !== null) && sum === c.amountCents;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    const r = await apiRequest(url + "/allocate", { method: "POST", body: { amounts: c.parts.map((p, i) => ({ subOrderId: p.id, amountCents: cents[i] })) } });
    setBusy(false);
    setResult(r.ok ? { ok: true, text: "Saved. A seller with nothing in this dispute no longer has a payout hold from it." } : { ok: false, text: r.error });
    if (r.ok) reload();
  }

  return (
    <section className={cardCls} aria-labelledby="allocate-title" data-testid="allocation">
      <h2 id="allocate-title" className={h2Cls}>Who it&apos;s about</h2>
      <p className={`${mutedCls} mt-1`}>The bank only gives us one amount for the whole payment. Say how much of the {fmtCents(c.amountCents)} belongs to each seller. If the dispute is lost, each one&apos;s share is worked out from this.</p>
      {isSuper ? (
        <form onSubmit={save} className="mt-4 space-y-3" noValidate>
          {c.parts.map((p) => (
            <label key={p.id} className="flex flex-wrap items-center justify-between gap-3 text-sm text-slate-700 dark:text-slate-200">
              <span className="min-w-0"><span className="font-semibold">{p.shop}</span><span className="block text-xs text-slate-500 dark:text-slate-300">{p.items}</span></span>
              <span className="flex items-center gap-1">$<input className={`${boxCls} w-32 text-right tabular-nums`} inputMode="decimal" autoComplete="off" aria-label={"Amount for " + p.shop + ", in dollars"} value={amounts[p.id] ?? ""} onChange={(e) => setAmounts({ ...amounts, [p.id]: e.target.value })} disabled={busy} /></span>
            </label>
          ))}
          <p className={mutedCls} aria-live="polite">{fmtCents(sum)} of {fmtCents(c.amountCents)} so far.</p>
          <button type="submit" className={primaryBtn} disabled={busy || !ready}>{busy ? "Saving..." : "Save who it's about"}</button>
        </form>
      ) : <p className={`${mutedCls} mt-3`}>A Super Admin has to do this.</p>}
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
    </section>
  );
}

export function Evidence({ c, url, isSuper, reload }: Props) {
  const [fields, setFields] = useState<DisputeEvidence>(c.evidence.fields);
  const [version, setVersion] = useState(c.evidence.version);
  const [saved, setSaved] = useState(JSON.stringify(c.evidence.fields));
  const [busy, setBusy] = useState<"fill" | "save" | "submit" | null>(null);
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const length = evidenceLength(fields);
  const changed = JSON.stringify(fields) !== saved;
  const answers = c.parts.filter((p) => p.answer);

  async function fill() {
    setBusy("fill");
    setResult(null);
    const r = await apiRequest<{ fields: DisputeEvidence }>(url + "/evidence", { method: "POST", body: { action: "prefill" } });
    setBusy(null);
    if (!r.ok) return setResult({ ok: false, text: r.error });
    // What somebody already wrote stays.
    setFields((now) => Object.fromEntries(FORM_FIELDS.flatMap((f) => { const v = now[f]?.trim() ? now[f] : r.data.fields[f]; return v ? [[f, v]] : []; })));
    setResult({ ok: true, text: "We filled in the empty boxes from the order. Read all of it and take out anything the bank doesn't need, then save." });
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setResult(null);
    const r = await apiRequest<{ version: number; atStripe: boolean }>(url + "/evidence", { method: "POST", body: { action: "save", version, fields } });
    setBusy(null);
    if (!r.ok) return setResult({ ok: false, text: r.error });
    setVersion(r.data.version);
    setSaved(JSON.stringify(fields));
    setResult({ ok: true, text: r.data.atStripe ? "Draft saved, here and in Stripe. The bank hasn't seen it." : "Draft saved here. Stripe didn't take it just now, but sending it to the bank sends all of it again." });
  }
  async function submit() {
    setBusy("submit");
    setResult(null);
    const r = await apiRequest(url + "/submit", { method: "POST", body: { expectedCents: c.amountCents, version } });
    setBusy(null);
    if (!r.ok) return setResult({ ok: false, text: r.error });
    setAsking(false);
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="evidence-title" data-testid="evidence">
      <h2 id="evidence-title" className={h2Cls}>Evidence</h2>
      <p className={`${mutedCls} mt-1`}>This is what the bank reads. Saving keeps a draft. You can change it until it&apos;s sent, and it can only be sent once.</p>
      {answers.length > 0 && (
        <div className="mt-4 space-y-3" data-testid="seller-answers">
          {answers.map((p) => (
            <div key={p.id} className="rounded-lg border border-slate-200 px-4 py-3 text-sm text-slate-700 dark:border-slate-600 dark:text-slate-200">
              <p className="text-xs"><span className="font-bold">{p.shop}</span> told us, {fmtDateTime(p.answer!.at)}</p>
              <p className="mt-1 whitespace-pre-wrap break-words">{p.answer!.text}</p>
            </div>
          ))}
        </div>
      )}
      <button type="button" className={`${quietBtn} mt-4`} onClick={fill} disabled={busy !== null}>{busy === "fill" ? "Filling in..." : "Fill in from the order"}</button>
      <form onSubmit={save} className="mt-4 space-y-4" noValidate>
        {FORM_FIELDS.map((f) => (
          <label key={f} className="block">
            <span className={labelCls}>{FIELD_TEXT[f].label}</span>
            {FIELD_TEXT[f].long
              ? <textarea className={boxCls} rows={f === "uncategorized_text" ? 12 : 3} value={fields[f] ?? ""} onChange={(e) => setFields({ ...fields, [f]: e.target.value })} disabled={busy !== null} />
              : <input className={boxCls} value={fields[f] ?? ""} onChange={(e) => setFields({ ...fields, [f]: e.target.value })} disabled={busy !== null} />}
          </label>
        ))}
        <p className={length > EVIDENCE_MAX_CHARS ? "text-sm font-semibold text-red-700 dark:text-red-300" : mutedCls} data-testid="evidence-length">{length.toLocaleString("en-US")} of {EVIDENCE_MAX_CHARS.toLocaleString("en-US")} characters</p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={quietBtn} disabled={busy !== null || length === 0 || length > EVIDENCE_MAX_CHARS || !changed}>{busy === "save" ? "Saving..." : "Save draft"}</button>
          {isSuper && <button type="button" className={primaryBtn} disabled={busy !== null || changed || length === 0 || c.can.submitProblem !== null} onClick={() => { setResult(null); setAsking(true); }}>Send to the bank</button>}
        </div>
        <p className={mutedCls}>{!isSuper ? "A Super Admin sends it to the bank." : changed ? "Save the draft first, then you can send it." : ""} Photos and files can only be added in Stripe. {c.stripeUrl ? <>Do that <a href={c.stripeUrl} target="_blank" rel="noreferrer" className="font-semibold text-navy underline underline-offset-2 dark:text-sky-200">on the dispute&apos;s page there</a> before you send this.</> : "This is a test dispute, so it has no page there."}</p>
      </form>
      <div aria-live="polite">{result && !asking && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      <ConfirmDialog
        open={asking} busy={busy === "submit"} error={result && !result.ok ? result.text : null} onConfirm={submit} onCancel={() => { setAsking(false); setResult(null); }}
        title={"Send the evidence for this " + fmtCents(c.amountCents) + " dispute?"} confirmLabel="Send to the bank"
      >
        <p>The bank gets what you saved, plus any files added in Stripe. It can&apos;t be changed or taken back, and you can&apos;t send anything more later.</p>
        <p>The bank then decides. That can take a few months.</p>
      </ConfirmDialog>
    </section>
  );
}

export function AcceptLoss({ c, url, isSuper, reload }: Props) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (c.isInquiry) return null;
  const sellers = c.parts.filter((p) => p.sellerShareCents);

  async function accept() {
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/accept", { method: "POST", body: { expectedCents: c.amountCents } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setAsking(false);
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="accept-title" data-testid="accept-loss">
      <h2 id="accept-title" className={h2Cls}>Give it up</h2>
      <p className={`${mutedCls} mt-1`}>If the buyer is right, you can accept the dispute instead of answering it. The buyer keeps the money, and Stripe doesn&apos;t return its dispute fee.</p>
      {isSuper ? <button type="button" className={`${dangerBtn} mt-3`} disabled={c.can.acceptProblem !== null || !c.allocated} onClick={() => setAsking(true)}>Accept the loss</button> : <p className={`${mutedCls} mt-3`}>Only a Super Admin can do that.</p>}
      {isSuper && !c.allocated && <p className={`${mutedCls} mt-2`}>Say who it&apos;s about first.</p>}
      <ConfirmDialog open={asking} busy={busy} error={error} tone="danger" title={"Accept the loss of " + fmtCents(c.amountCents) + "?"} confirmLabel={"Accept the loss of " + fmtCents(c.amountCents)} onConfirm={accept} onCancel={() => { setAsking(false); setError(null); }}>
        <p>The buyer keeps the money, and this can&apos;t be undone.</p>
        {sellers.length === 0
          ? <p>Fixer Nation carries the whole amount.</p>
          : <ul className="list-disc space-y-1 pl-5">{sellers.map((p) => <li key={p.id}>{p.shop} pays {fmtCents(p.sellerShareCents!)}. We take it from their reserve first, then from what we&apos;ve sent them, and the rest from their next payouts.</li>)}</ul>}
      </ConfirmDialog>
    </section>
  );
}
