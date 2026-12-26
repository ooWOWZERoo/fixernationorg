// How a buyer case gets decided: an admin recommends, and a Super Admin sees who pays before approving.
import Link from "next/link";
import { useState } from "react";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { Effects, Group, Row } from "@/components/admin/market/RefundPanel";
import { ConfirmDialog, apiRequest, cardCls, fmtCents, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn } from "@/components/admin/market/ui";
import type { CaseOutcome } from "@/lib/market/case-core";
import type { AdminCase } from "@/lib/market/case-admin-views";
import { REASON, isRefund, type DecisionState, type WhoPays } from "@/lib/market/case-decision-core";
import type { ApprovalPreview, DecisionResult } from "@/lib/market/case-decisions";
import { OUTCOME_TEXT } from "@/lib/market/case-text";
import { MAX_NOTE, MIN_NOTE, adminOrderPath, type StatusText } from "@/lib/market/order-text";
import { formatBps, parseDollarsToCents } from "@/lib/market/terms-form";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const boxCls = `${inputCls} dark:bg-slate-900`;
const plain = (cents: number) => (cents / 100).toFixed(2);

const STATE: Record<DecisionState, StatusText> = {
  waiting: { tone: "action", text: "Waiting for approval" },
  replaced: { tone: "neutral", text: "Replaced" },
  running: { tone: "watch", text: "Approved, not finished" },
  failed: { tone: "action", text: "Didn't go through" },
  done: { tone: "ok", text: "Carried out" },
};

type Result = { ok: boolean; text: string } | null;

function resultText(r: DecisionResult): Result {
  if (r.state === "done") return { ok: true, text: "Done. The case is settled and both sides have been told." };
  if (r.state === "finishing") return { ok: true, text: "The buyer's refund went through. We're still waiting for Stripe on a few steps, and the case settles by itself once they're done." };
  if (r.state === "waiting") return { ok: false, text: "Stripe hasn't given a clear answer yet, so the case stays open. It's checked again every hour, or you can press Finish in a few minutes." };
  if (r.state === "part") return { ok: false, text: "Only part of the refund got to the buyer, so the case stays open. " + (r.failure ? r.failure + " " : "") + "You can send the rest below." };
  return { ok: false, text: "The refund didn't go through, so the case stays open. " + (r.failure ?? "") };
}

/** Says so when the bank sent the refund back. Admins only: the buyer hears from whoever sorts it out. */
export function CameBack({ c }: { c: AdminCase }) {
  if (!c.cameBack) return null;
  const { when, refundCents } = c.cameBack;
  return (
    <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-900 xl:col-span-2 dark:border-red-800 dark:bg-red-950 dark:text-red-50" data-testid="refund-came-back">
      <p className="font-bold">The refund of {fmtCents(refundCents)} didn&apos;t reach the buyer</p>
      <p className="mt-1">
        {when === "unpaid"
          ? "Their bank sent it back, so the buyer still hasn't been paid and this case stays open. You can send it again below. If the buyer got their money another way, a Super Admin can close the case as refunded."
          : "Their bank sent it back after this case was settled, so the buyer may still be waiting for the money. The order is on hold until somebody has looked at it."}
      </p>
      <p className="mt-2"><Link href={adminOrderPath(c.orderId)} className="font-semibold underline underline-offset-2">{when === "unpaid" ? "See the order" : "Go to the order review"}</Link></p>
    </div>
  );
}

export function CaseDecisions({ c, url, isSuper, reload }: { c: AdminCase; url: string; isSuper: boolean; reload: () => void }) {
  const [result, setResult] = useState<Result>(null);
  const done = (r: Result) => {
    setResult(r);
    reload();
  };
  const waiting = c.decisions.find((d) => d.state === "waiting");
  const unsent = c.decisions.find((d) => d.rest);
  const running = unsent ? undefined : c.decisions.find((d) => d.state === "running");
  const closed = c.status === "RESOLVED" || c.status === "WITHDRAWN";
  return (
    <section className={cardCls} aria-labelledby="decision-title" data-testid="case-decisions">
      <h2 id="decision-title" className={h2Cls}>Decision</h2>
      {c.decisions.length === 0 && <p className={`${mutedCls} mt-2`}>{closed ? "This case ended without a decision from us." : "Nobody has recommended anything yet."}</p>}
      <ul className="mt-3 divide-y divide-slate-100 text-sm dark:divide-slate-700">
        {c.decisions.map((d) => (
          <li key={d.id} className="space-y-1 py-3 text-slate-600 dark:text-slate-300" data-testid="decision">
            <p className="flex flex-wrap items-center gap-2">
              <StatusChip tone={STATE[d.state].tone}>{STATE[d.state].text}</StatusChip>
              <span className="font-bold text-slate-900 dark:text-white">{OUTCOME_TEXT[d.outcome]}{d.amountCents > 0 && ", " + fmtCents(d.amountCents) + " before tax"}</span>
            </p>
            <p className="whitespace-pre-wrap break-words">{d.reason}</p>
            {d.returnOverrideReason && <p>Doesn&apos;t wait for the return: {d.returnOverrideReason}</p>}
            {d.waiverReason && <p>We carry the card fee: {d.waiverReason}</p>}
            <p className="text-xs">Recommended by {d.recommendedBy}, {fmtDateTime(d.createdAt)}.{d.approvedBy && " Approved by " + d.approvedBy + ", " + fmtDateTime(d.approvedAt) + "."}{d.refundCents ? " Refund with tax: " + fmtCents(d.refundCents) + "." : ""}{d.platformCents ? " Approved for us to cover: " + fmtCents(d.platformCents) + "." : ""}</p>
            {d.rest && (
              <p className="font-semibold text-red-700 dark:text-red-300" data-testid="decision-rest">
                The buyer paid in two goes, so this refund was sent as two. {fmtCents(d.rest.sentCents)} went through and {fmtCents(d.rest.leftCents)} still has to be sent.{d.rest.why && " " + d.rest.why}
              </p>
            )}
            {d.failure && <p className="font-semibold text-red-700 dark:text-red-300" data-testid="decision-failure">{d.failure}</p>}
          </li>
        ))}
      </ul>
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      {!closed && (
        <>
          {waiting && (isSuper ? <Approve c={c} decision={waiting} url={url} onDone={done} /> : <p className={`${mutedCls} mt-3`}>A Super Admin has to approve this. You can still recommend something else below.</p>)}
          {running && isSuper && <Finish decisionId={running.id} url={url} onDone={done} />}
          {unsent?.rest && isSuper && <Finish decisionId={unsent.id} leftCents={unsent.rest.leftCents} url={url} onDone={done} />}
          {c.decide.problem ? <p className={`${mutedCls} mt-3`} data-testid="cannot-recommend">{c.decide.problem}</p> : <Recommend key={c.decisions.length} c={c} url={url} replaces={waiting !== undefined} onDone={done} />}
          {((c.decide.sendAgain && !running) || unsent?.rest?.cameBack) && isSuper && <CloseRefunded url={url} onDone={done} />}
        </>
      )}
    </section>
  );
}

function Finish({ decisionId, leftCents, url, onDone }: { decisionId: string; leftCents?: number; url: string; onDone: (r: Result) => void }) {
  const [busy, setBusy] = useState(false);
  async function finish() {
    setBusy(true);
    const r = await apiRequest<{ result: DecisionResult }>(url + "/approve", { method: "POST", body: { action: "finish", decisionId } });
    setBusy(false);
    onDone(r.ok ? resultText(r.data.result) : { ok: false, text: r.error });
  }
  return (
    <div className="mt-3">
      <p className={mutedCls}>{leftCents !== undefined ? "This was already approved. Only the missing part is sent, and what went through stays as it is." : "This was approved, but the refund hasn't finished. Finishing it can't refund the buyer twice."}</p>
      <button type="button" className={`${quietBtn} mt-2`} disabled={busy} onClick={finish}>{busy ? "Asking Stripe..." : leftCents !== undefined ? "Send the missing " + fmtCents(leftCents) : "Finish"}</button>
    </div>
  );
}

function CloseRefunded({ url, onDone }: { url: string; onDone: (r: Result) => void }) {
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function close() {
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ result: DecisionResult }>(url + "/approve", { method: "POST", body: { action: "close_refunded", reason } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setAsking(false);
    onDone(resultText(r.data.result));
  }
  return (
    <div className="mt-5 border-t border-slate-100 pt-5 dark:border-slate-700" data-testid="close-refunded">
      <h3 className="font-bold text-slate-800 dark:text-slate-100">Does the buyer already have their money?</h3>
      <p className={`${mutedCls} mt-1`}>If you paid them another way, or refunded them in the Stripe Dashboard, close the case here. This sends no money.</p>
      <label className="mt-3 block">
        <span className={labelCls}>How did the buyer get their money?</span>
        <textarea className={boxCls} rows={2} maxLength={MAX_NOTE} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
        <span className="mt-1 block text-xs text-slate-500 dark:text-slate-300">Only admins see this.</span>
      </label>
      <button type="button" className={`${quietBtn} mt-2`} disabled={busy || reason.trim().length < MIN_NOTE} onClick={() => setAsking(true)}>Close as refunded</button>
      <ConfirmDialog open={asking} busy={busy} error={asking ? error : null} tone="danger" onConfirm={close} onCancel={() => { setAsking(false); setError(null); }} title="Close this case as refunded?" confirmLabel="Close as refunded">
        <p>Check in Stripe first that the buyer has been paid. After this, the refund can&apos;t be sent again from the case, and both sides are told it&apos;s settled.</p>
        <p>The payout hold from this case is lifted. The review hold on the order stays.</p>
      </ConfirmDialog>
    </div>
  );
}

const CHOICES: { outcome: CaseOutcome; help: string }[] = [
  { outcome: "REFUND_FULL", help: "The buyer gets everything this case can cover." },
  { outcome: "REFUND_PARTIAL", help: "The buyer gets part of it. You choose how much." },
  { outcome: "REPLACEMENT", help: "The seller puts it right. We refund nothing and stop holding the payout for this case." },
  { outcome: "NO_REFUND", help: "The buyer gets nothing back, and we stop holding the payout for this case." },
];

function Recommend({ c, url, replaces, onDone }: { c: AdminCase; url: string; replaces: boolean; onDone: (r: Result) => void }) {
  const { suggestion, fullCents, returnProblem, sendAgain } = c.decide;
  const [outcome, setOutcome] = useState<CaseOutcome | null>(suggestion?.outcome ?? null);
  const [amount, setAmount] = useState(suggestion?.cents ? plain(suggestion.cents) : "");
  const [reason, setReason] = useState("");
  const [override, setOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asksAmount = outcome === "REFUND_PARTIAL" && !sendAgain;
  const cents = asksAmount ? parseDollarsToCents(amount) : null;
  const refunds = outcome !== null && isRefund(outcome);
  const asksOverride = refunds && returnProblem !== null;
  const ready = outcome !== null && reason.trim().length >= REASON.min && (!asksAmount || (cents !== null && cents > 0 && cents < fullCents)) && (!asksOverride || override.trim().length >= MIN_NOTE);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/recommend", { method: "POST", body: { outcome, cents, reason, overrideReason: asksOverride ? override : null } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onDone({ ok: true, text: "Your recommendation is saved. Nothing happens until a Super Admin approves it." });
  }

  return (
    <form onSubmit={save} className="mt-5 border-t border-slate-100 pt-5 dark:border-slate-700" data-testid="recommend-form" noValidate>
      <h3 className="font-bold text-slate-800 dark:text-slate-100">{sendAgain ? "Send the refund again" : replaces ? "Recommend something else" : "Recommend a decision"}</h3>
      <p className={`${mutedCls} mt-1`}>{sendAgain ? "The buyer gets the same amount as before. The seller was already charged for it, so they don't pay twice. Nothing moves until a Super Admin approves it." : suggestion ? "We filled this in from the seller's answer and the return terms. Change it if you see it differently." : "This moves no money."}{replaces && " It takes the place of the recommendation above."}</p>
      {!sendAgain && c.returns && c.returns.restockingFeeBps > 0 && <p className={`${mutedCls} mt-1`}>The return terms allow a restocking fee of {formatBps(c.returns.restockingFeeBps)}.</p>}
      <fieldset className="mt-4 space-y-2" disabled={busy}>
        <legend className={labelCls}>What should happen?</legend>
        {CHOICES.filter((o) => !sendAgain || o.outcome === sendAgain.outcome).map((o) => {
          const off = isRefund(o.outcome) && fullCents <= 0;
          return (
            <label key={o.outcome} className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-600">
              <input type="radio" name="outcome" className="mt-0.5" checked={outcome === o.outcome} disabled={off} onChange={() => setOutcome(o.outcome)} />
              <span className="text-slate-700 dark:text-slate-200"><span className="font-semibold">{OUTCOME_TEXT[o.outcome]}{(sendAgain || o.outcome === "REFUND_FULL") && ", " + fmtCents(fullCents) + " before tax"}</span><span className="block text-xs text-slate-500 dark:text-slate-300">{off ? "There's nothing left to refund." : sendAgain ? "The refund that came back, once more." : o.help}</span></span>
            </label>
          );
        })}
      </fieldset>
      {asksAmount && (
        <label className="mt-4 block max-w-xs">
          <span className={labelCls}>Refund, before tax ($)</span>
          <input className={boxCls} inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy} />
          <span className="mt-1 block text-xs text-slate-500 dark:text-slate-300">Less than {fmtCents(fullCents)}. Sales tax is added in proportion.</span>
        </label>
      )}
      {asksOverride && (
        <label className="mt-4 block">
          <span className={labelCls}>Why shouldn&apos;t the refund wait for the item?</span>
          <textarea className={boxCls} rows={2} maxLength={MAX_NOTE} value={override} onChange={(e) => setOverride(e.target.value)} disabled={busy} data-testid="override-reason" />
          <span className="mt-1 block text-xs text-slate-500 dark:text-slate-300">{returnProblem} Only admins see this.</span>
        </label>
      )}
      <label className="mt-4 block">
        <span className={labelCls}>Reason</span>
        <textarea className={boxCls} rows={3} maxLength={REASON.max} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} data-testid="decision-reason" />
        <span className="mt-1 block text-xs text-slate-500 dark:text-slate-300">The buyer and the seller both read this once it&apos;s approved. Leave out anything private.</span>
      </label>
      <button type="submit" className={`${primaryBtn} mt-4`} disabled={busy || !ready}>{busy ? "Saving..." : "Save recommendation"}</button>
      {error && <div className="mt-3" role="alert"><FormMessage ok={false}>{error}</FormMessage></div>}
    </form>
  );
}

function Approve({ c, decision: d, url, onDone }: { c: AdminCase; decision: AdminCase["decisions"][number]; url: string; onDone: (r: Result) => void }) {
  const [waive, setWaive] = useState(false);
  const [waiverReason, setWaiverReason] = useState("");
  const [preview, setPreview] = useState<ApprovalPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refunds = isRefund(d.outcome);

  async function check() {
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ preview: ApprovalPreview }>(url + "/approve", { method: "POST", body: { action: "preview", decisionId: d.id, waive } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setPreview(r.data.preview);
  }

  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ result: DecisionResult }>(url + "/approve", {
      method: "POST", body: { action: "confirm", decisionId: d.id, waiverReason: refunds && waive ? waiverReason : null, expectedCents: preview.refundCents, expectedPlatformCents: preview.pays?.platformCents ?? 0, expectedCardFeeCents: preview.refund?.ourCardFeeCents ?? 0 },
    });
    setBusy(false);
    // The dialog stays open. Trying again is safe: a decision can only be approved once.
    if (!r.ok) return setError(r.error);
    setPreview(null);
    onDone(resultText(r.data.result));
  }

  return (
    <div className="mt-4 rounded-lg border border-slate-200 p-4 dark:border-slate-600" data-testid="approve">
      <h3 className="font-bold text-slate-800 dark:text-slate-100">Approve this recommendation</h3>
      {refunds && (
        <label className="mt-3 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-0.5" checked={waive} onChange={(e) => setWaive(e.target.checked)} disabled={busy} />
          <span>We&apos;ll cover the card fee<span className="block text-xs text-slate-500 dark:text-slate-300">Stripe keeps its fee on a refund. The seller carries it unless you tick this.</span></span>
        </label>
      )}
      {refunds && waive && (
        <label className="mt-3 block">
          <span className={labelCls}>Why should we cover it?</span>
          <textarea className={boxCls} rows={2} maxLength={MAX_NOTE} value={waiverReason} onChange={(e) => setWaiverReason(e.target.value)} disabled={busy} />
        </label>
      )}
      <button type="button" className={`${primaryBtn} mt-3`} disabled={busy || (refunds && waive && waiverReason.trim().length < MIN_NOTE)} onClick={check}>{busy && !preview ? "Checking..." : refunds ? "See who pays" : "See what this does"}</button>
      {error && !preview && <div className="mt-3" role="alert"><FormMessage ok={false}>{error}</FormMessage></div>}
      <ConfirmDialog
        open={preview !== null} busy={busy} error={preview ? error : null} tone={refunds ? "danger" : "primary"} onConfirm={confirm} onCancel={() => { setPreview(null); setError(null); }}
        title={preview && refunds ? "Refund " + fmtCents(preview.refundCents) + " to " + (c.buyer.name ?? c.buyer.email) + "?" : "Close this case without a refund?"}
        confirmLabel={preview && refunds ? "Approve and refund " + fmtCents(preview.refundCents) : "Approve"}
      >
        {preview?.refund && preview.pays ? (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto">
            <PayRows pays={preview.pays} shop={c.shop} />
            <Effects p={preview.refund} />
          </div>
        ) : <p>{OUTCOME_TEXT[d.outcome]}. The buyer and {c.shop} are told the outcome and the reason.</p>}
        <p>The payout hold from this case is lifted. Any other hold on the order stays.</p>
      </ConfirmDialog>
    </div>
  );
}

function PayRows({ pays: p, shop }: { pays: WhoPays; shop: string }) {
  const row = (label: string, cents: number) => cents > 0 && <Row label={label} value={fmtCents(cents)} />;
  return (
    <div data-testid="who-pays">
      <Group title="Who pays">
        <Row label={shop + " pays"} value={fmtCents(p.costCents - p.platformCents)} strong />
        {row("From their reserve", p.reserveCents)}
        {row("From money for this order we haven't sent", p.unsentCents)}
        {row("Taken back from what we sent them", p.takeBackCents)}
        {row("From their next payouts", p.nextPayoutCents)}
        {row("They'll still owe us", p.owedCents)}
        <Row label="Fixer Nation covers" value={fmtCents(p.platformCents)} strong />
      </Group>
    </div>
  );
}
