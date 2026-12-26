import { useState } from "react";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import { ConfirmDialog, apiRequest, cardCls, fmtCents, fmtDateTime, inputCls, labelCls, quietBtn } from "@/components/admin/market/ui";
import { refundResultText, refundStatusText } from "@/lib/market/order-text";
import type { AdminOrder } from "@/lib/market/order-views";
import type { RefundPreview, RefundResult } from "@/lib/market/refund";
import { parseDollarsToCents } from "@/lib/market/terms-form";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const boxCls = `${inputCls} dark:bg-slate-900`;
const plain = (cents: number) => (cents / 100).toFixed(2);

type Result = { ok: boolean; text: string } | null;

/** Everything an admin sees about refunds on an order. Only a Super Admin gets the form, and the server checks again. */
export function RefundPanel({ order, url, isSuper, reload }: { order: AdminOrder; url: string; isSuper: boolean; reload: () => void }) {
  const [result, setResult] = useState<Result>(null);
  const paid = order.payments.some((p) => p.status === "PAID");
  const left = order.subOrders.some((s) => s.shippingLeftCents > 0 || s.lines.some((l) => l.leftCents > 0));
  if (!paid) return null;
  const done = (text: Result) => {
    setResult(text);
    reload();
  };
  return (
    <section className={cardCls} aria-labelledby="refunds-title" data-testid="refunds">
      <h2 id="refunds-title" className={h2Cls}>Refunds</h2>
      {order.refunds.length === 0 ? <p className={`${mutedCls} mt-2`}>Nothing has been refunded.</p> : <RefundList order={order} url={url} isSuper={isSuper} onDone={done} />}
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
      {/* The amounts start over once something was refunded. */}
      {isSuper && left && <RefundForm key={order.refunds.length + ":" + order.refundedCents} order={order} url={url} onDone={done} />}
      {!isSuper && left && <p className={`${mutedCls} mt-3`}>Only a Super Admin can refund a buyer.</p>}
    </section>
  );
}

function RefundList({ order, url, isSuper, onDone }: { order: AdminOrder; url: string; isSuper: boolean; onDone: (r: Result) => void }) {
  const [busy, setBusy] = useState(false);
  const booking = order.subOrders.some((s) => s.booking);

  async function finish(refundId: string) {
    setBusy(true);
    const r = await apiRequest<{ refund: RefundResult }>(url + "/refund", { method: "POST", body: { action: "finish", refundId } });
    setBusy(false);
    onDone(r.ok ? refundResultText(r.data.refund) : { ok: false, text: r.error });
  }

  return (
    <ul className="mt-3 divide-y divide-slate-100 text-sm dark:divide-slate-700" data-testid="refund-list">
      {order.refunds.map((r) => {
        const status = refundStatusText(r);
        const unfinished = r.status === "PENDING" || r.status === "PROCESSING" || r.settledAt === null;
        return (
          <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 text-slate-600 dark:text-slate-300">
              <p className="flex flex-wrap items-center gap-2">
                <StatusChip tone={status.tone}>{status.text}</StatusChip>
                <span className="font-bold tabular-nums text-slate-900 dark:text-white">{fmtCents(r.amountCents)}</span>
                <span>{fmtDateTime(r.createdAt)}</span>
              </p>
              <p className="mt-1">{r.canceledBy ? "Canceled by the " + r.canceledBy + ": " : ""}{r.reason}</p>
              {r.processingWaived && <p className="mt-1">Card fee on us{r.waivedCents !== null && ", " + fmtCents(r.waivedCents)}: {r.waiverReason}</p>}
              {r.failure && <p className="mt-1">{r.failure}</p>}
              {r.reversals.map((v) => (
                <p key={v.id} className="mt-1">
                  {v.status === "SENT" ? fmtCents(v.amountCents) + " was taken back from the seller." : v.status === "FAILED" ? "We couldn't take " + fmtCents(v.amountCents) + " back from the seller. " + (v.failure ?? "") + " It comes out of their next payout." : "Taking " + fmtCents(v.amountCents) + " back from the seller isn't confirmed yet."}
                </p>
              ))}
              {r.stripeRefundId && <p className="mt-1 break-all font-mono text-xs">{r.stripeRefundId}</p>}
            </div>
            {isSuper && r.canceledBy && booking && !unfinished && !r.processingWaived && r.status !== "FAILED" && <CoverCardFee url={url} refundId={r.id} onDone={onDone} />}
            {isSuper && unfinished && r.status !== "FAILED" && <button type="button" className={quietBtn} disabled={busy} onClick={() => finish(r.id)}>{busy ? "Asking Stripe..." : "Check with Stripe"}</button>}
          </li>
        );
      })}
    </ul>
  );
}

/** After a booking was canceled. Goods orders get this choice before the refund is sent. */
function CoverCardFee({ url, refundId, onDone }: { url: string; refundId: string; onDone: (r: Result) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ waivedCents: number }>(url + "/refund", { method: "POST", body: { action: "waive", refundId, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    onDone({ ok: true, text: "We now carry the card fee of " + fmtCents(r.data.waivedCents) + ". The seller no longer owes it." });
  }

  return (
    <>
      <button type="button" className={quietBtn} onClick={() => setOpen(true)} data-testid="cover-card-fee">Cover the card fee</button>
      <ConfirmDialog open={open} title="Cover the card fee?" confirmLabel="Cover it" busy={busy} error={error} confirmDisabled={reason.trim().length < 5} onConfirm={send} onCancel={() => { setOpen(false); setError(null); }}>
        <p>Stripe kept its fee on this refund, and the seller carries it. If you cover it, it comes out of our money and you can&apos;t change it back.</p>
        <label className="block">
          <span className={labelCls}>Why should we cover it?</span>
          <textarea className={boxCls} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
        </label>
      </ConfirmDialog>
    </>
  );
}

const LATE_WAIVER = "The buyer paid after the checkout had ended.";

function RefundForm({ order: o, url, onDone }: { order: AdminOrder; url: string; onDone: (r: Result) => void }) {
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  // The seller never had a sale when the payment came in late. It's only a suggestion, and can be unticked.
  const [waive, setWaive] = useState(o.late);
  const [waiverReason, setWaiverReason] = useState(o.late ? LATE_WAIVER : "");
  const [preview, setPreview] = useState<RefundPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [nonce, setNonce] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const all = Object.fromEntries(o.subOrders.flatMap((s) => [...s.lines.map((l) => [l.id, l.leftCents] as const), [s.id, s.shippingLeftCents] as const]));
  const cents = (key: string): number | null => ((amounts[key] ?? "").trim() === "" ? 0 : parseDollarsToCents(amounts[key]));
  const bad = Object.keys(all).some((k) => cents(k) === null || cents(k)! > all[k]);
  const total = bad ? 0 : Object.keys(all).reduce((n, k) => n + cents(k)!, 0);
  const canCheck = !bad && total > 0 && reason.trim().length >= 5 && (!waive || waiverReason.trim().length >= 5);
  const request = () => ({ lines: o.subOrders.flatMap((s) => s.lines.map((l) => ({ lineId: l.id, cents: cents(l.id) ?? 0 }))), shipping: o.subOrders.map((s) => ({ subOrderId: s.id, cents: cents(s.id) ?? 0 })) });

  async function check(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ preview: RefundPreview }>(url + "/refund", { method: "POST", body: { action: "preview", ...request(), waive } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setPreview(r.data.preview);
    setNonce(crypto.randomUUID());
    setOpen(true);
  }

  async function send() {
    if (!preview) return;
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ refund: RefundResult }>(url + "/refund", { method: "POST", body: { action: "send", ...request(), reason, waiverReason: waive ? waiverReason : null, nonce, expectedCents: preview.amountCents } });
    setBusy(false);
    // The dialog keeps its number, so pressing the button again can't refund twice.
    if (!r.ok) return setError(r.error);
    setOpen(false);
    onDone(refundResultText(r.data.refund));
  }

  const amount = (key: string, label: string) => (
    <div key={key} className="flex flex-wrap items-center justify-between gap-3 py-2">
      <label htmlFor={"refund-" + key} className="min-w-0 flex-1 text-sm text-slate-700 dark:text-slate-200">
        {label}
        <span className="block text-xs text-slate-500 dark:text-slate-400">{all[key] === 0 ? "Nothing left to refund" : "Up to " + fmtCents(all[key]) + ", before tax"}</span>
      </label>
      <input
        id={"refund-" + key} className={`${boxCls} !w-32 text-right tabular-nums`} inputMode="decimal" placeholder="0.00" autoComplete="off" value={amounts[key] ?? ""} disabled={busy || all[key] === 0}
        aria-invalid={cents(key) === null || cents(key)! > all[key]} onChange={(e) => setAmounts({ ...amounts, [key]: e.target.value })}
      />
    </div>
  );

  return (
    <form onSubmit={check} className="mt-5 border-t border-slate-100 pt-5 dark:border-slate-700" data-testid="refund-form" noValidate>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold text-slate-800 dark:text-slate-100">Refund the buyer</h3>
        <button type="button" className={quietBtn} disabled={busy} onClick={() => setAmounts(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v > 0 ? plain(v) : ""])))}>Fill in everything that&apos;s left</button>
      </div>
      {o.subOrders.map((s) => (
        <fieldset key={s.id} className="mt-4">
          <legend className={labelCls}>{s.seller.displayName}</legend>
          <div className="divide-y divide-slate-100 dark:divide-slate-700">
            {s.lines.map((l) => amount(l.id, l.quantity + " x " + l.titleSnapshot))}
            {s.shippingCents > 0 && amount(s.id, "Shipping")}
          </div>
        </fieldset>
      ))}
      {bad && <p className="mt-2 text-sm text-red-700 dark:text-red-300" role="alert">One of these amounts isn&apos;t a price, or is more than what&apos;s left.</p>}
      <p className={`${mutedCls} mt-2`}>Sales tax is added in proportion. A refund doesn&apos;t put anything back in stock.</p>
      <label className="mt-4 block">
        <span className={labelCls}>Why are you refunding this?</span>
        <textarea className={boxCls} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} data-testid="refund-reason" />
      </label>
      <label className="mt-4 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
        <input type="checkbox" className="mt-0.5" checked={waive} onChange={(e) => setWaive(e.target.checked)} disabled={busy} data-testid="refund-waive" />
        <span>We&apos;ll cover the card fee<span className="block text-xs text-slate-500 dark:text-slate-400">Stripe keeps its fee on a refund. The seller carries it unless you tick this.</span></span>
      </label>
      {waive && (
        <label className="mt-3 block">
          <span className={labelCls}>Why should we cover it?</span>
          <textarea className={boxCls} rows={2} maxLength={500} value={waiverReason} onChange={(e) => setWaiverReason(e.target.value)} disabled={busy} data-testid="waiver-reason" />
        </label>
      )}
      <button type="submit" className={`${quietBtn} mt-4`} disabled={busy || !canCheck}>{busy && !open ? "Checking..." : "See what this does"}</button>
      {error && !open && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}
      <ConfirmDialog open={open && preview !== null} title={"Refund " + fmtCents(preview?.amountCents ?? 0) + " to " + (o.buyer.name ?? o.buyer.email) + "?"} confirmLabel={"Refund " + fmtCents(preview?.amountCents ?? 0)} tone="danger" busy={busy} error={open ? error : null} onConfirm={send} onCancel={() => { setOpen(false); setError(null); }}>
        {preview && <Effects p={preview} />}
      </ConfirmDialog>
    </form>
  );
}

/** What a refund does to everybody it touches. */
export function Effects({ p }: { p: RefundPreview }) {
  const fee = (cents: number | null) => (cents === null ? "Not known yet" : fmtCents(cents));
  return (
    <div className="space-y-4" data-testid="refund-preview">
      <Group title="The buyer">
        <Row label="Gets back" value={fmtCents(p.amountCents)} strong />
        {p.shippingCents > 0 && <Row label="Shipping in that" value={fmtCents(p.shippingCents)} />}
        {p.taxCents > 0 && <Row label="Sales tax in that" value={fmtCents(p.taxCents)} />}
      </Group>
      {p.parts.map((s) => (
        <Group key={s.subOrderId} title={s.shop}>
          <Row label="Comes off their earnings" value={fmtCents(s.sellerCents)} strong />
          {s.reserveCents > 0 && <Row label="Paid from their reserve" value={fmtCents(s.reserveCents)} />}
          {s.takeBackCents > 0 && <Row label="Taken back from what we sent them" value={fmtCents(s.takeBackCents)} />}
          {s.willOweCents > 0 && <Row label="They'll owe us for this order" value={fmtCents(s.willOweCents)} />}
        </Group>
      ))}
      <Group title="The card fee Stripe keeps">
        <Row label="The seller carries" value={fee(p.sellerCardFeeCents)} />
        <Row label="We carry" value={fee(p.ourCardFeeCents)} />
      </Group>
      <Group title="Us">
        <Row label="Our fee we give back" value={fmtCents(p.feeCents)} />
        {p.discountCents > 0 && <Row label="Discount we no longer pay for" value={fmtCents(p.discountCents)} />}
        {p.commissionCents > 0 && <Row label="Commission taken back from the affiliate" value={fmtCents(p.commissionCents)} />}
      </Group>
    </div>
  );
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="font-bold text-slate-800 dark:text-slate-100">{title}</h4>
      <dl className="mt-1">{children}</dl>
    </div>
  );
}

export function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={"flex justify-between gap-4 py-0.5" + (strong ? " font-bold text-slate-900 dark:text-white" : "")}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
