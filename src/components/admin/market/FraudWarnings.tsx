// Early fraud warnings nobody has looked at yet. Refunding is done on the order page, never from here.
import Link from "next/link";
import { useState } from "react";
import { FormMessage } from "@/components/dashboard/parts";
import { SimulatedBadge, apiRequest, cardCls, fmtDateTime, inputCls, labelCls, quietBtn } from "@/components/admin/market/ui";
import type { AdminChargebacks } from "@/lib/market/chargeback-views";
import { OWN_WARNING_TEXT } from "@/lib/market/chargeback-text";
import { MAX_NOTE, MIN_NOTE, adminOrderPath } from "@/lib/market/order-text";

type Warning = AdminChargebacks["warnings"][number];

export function FraudWarnings({ warnings, isSuper, reload }: { warnings: Warning[]; isSuper: boolean; reload: () => void }) {
  return (
    <section id="fraud-warnings" className={`${cardCls} mb-6 scroll-mt-24`} aria-labelledby="fraud-title" data-testid="fraud-warnings">
      <h2 id="fraud-title" className="font-display text-xl font-normal text-slate-900 dark:text-slate-100">Fraud warnings</h2>
      <p className="mt-1 max-w-3xl text-sm text-slate-500 dark:text-slate-300">The card network thinks these payments weren&apos;t made by the card&apos;s owner. A dispute often follows. Refunding the order before that avoids Stripe&apos;s dispute fee, and leaving it is fine if you know the order is good. Payouts wait until a Super Admin decides.</p>
      <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-700">
        {warnings.map((w) => <Item key={w.id} w={w} isSuper={isSuper} reload={reload} />)}
      </ul>
    </section>
  );
}

function Item({ w, isSuper, reload }: { w: Warning; isSuper: boolean; reload: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function done(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/admin/market/fraud-warnings/" + encodeURIComponent(w.id), { method: "POST", body: { note } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    reload();
  }

  return (
    <li className="py-4 text-sm text-slate-600 dark:text-slate-300" data-testid="fraud-warning">
      <p className="flex flex-wrap items-center gap-2">
        {w.orderId && <Link href={adminOrderPath(w.orderId)} className="font-semibold text-navy underline underline-offset-2 dark:text-sky-200">See the order</Link>}
        <span>{w.fraudType.replace(/_/g, " ")}, {fmtDateTime(w.createdAt)}</span>
        {w.simulated && <SimulatedBadge />}
      </p>
      {!w.actionable && <p className="mt-1">Stripe says there&apos;s nothing to do about this one, because it was already refunded or disputed.</p>}
      {w.own && <p className="mt-2" data-testid="own-warning">{OWN_WARNING_TEXT}</p>}
      {isSuper && !w.own && (
        <form onSubmit={done} className="mt-3 flex flex-wrap items-end gap-3">
          <label className="min-w-[16rem] flex-1">
            <span className={labelCls}>What did you decide?</span>
            <input className={`${inputCls} dark:bg-slate-900`} maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
          </label>
          <button type="submit" className={quietBtn} disabled={busy || note.trim().length < MIN_NOTE}>{busy ? "Saving..." : "Mark as handled and lift the hold"}</button>
        </form>
      )}
      {error && <div className="mt-3" role="alert"><FormMessage ok={false}>{error}</FormMessage></div>}
    </li>
  );
}
