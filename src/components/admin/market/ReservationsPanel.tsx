import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { LeftReason, ReleaseReport } from "@/lib/market/reservations";

const WHY: Record<LeftReason, string> = {
  stripe_unreachable: "Stripe didn't answer, so we don't know if it was paid.",
  wrong_stripe_mode: "It was started in a different Stripe mode from the one that's on now.",
  paid_not_finished: "Stripe says it was paid, but the order couldn't be finished.",
  session_unclear: "Stripe's answer wasn't clear.",
  release_failed: "The stock or the booked time couldn't be given back. Nothing was changed.",
};

function summary(r: ReleaseReport): string {
  if (r.checked === 0) return "Nothing is overdue.";
  const parts = [r.released + (r.released === 1 ? " checkout ended and what it held is free again" : " checkouts ended and what they held is free again")];
  if (r.paid > 0) parts.push(r.paid + (r.paid === 1 ? " was paid" : " were paid"));
  if (r.left.length > 0) parts.push(r.left.length + (r.left.length === 1 ? " is still on hold" : " are still on hold"));
  return parts.join(", ") + "." + (r.more ? " There may be more, so run it again." : "");
}

export function ReservationsPanel() {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ReleaseReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    const res = await apiRequest<ReleaseReport>("/api/admin/market/reservations/release", { method: "POST" });
    setBusy(false);
    if (res.ok) setReport(res.data);
    else setError(res.error);
  }

  return (
    <section aria-labelledby="holds-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="holds-title" className="font-display text-2xl font-normal text-navy dark:text-white">Stock and times on hold</h2>
        <button type="button" onClick={run} disabled={busy} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
          {busy ? "Checking..." : "Release overdue holds"}
        </button>
      </div>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        Starting a checkout holds the items, or the time for a booking. If the buyer doesn't pay before it runs out, this gives them back. We check with Stripe first, and every new checkout clears a few overdue ones too.
      </p>
      <div role="status">
        {error && <p className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
        {report && !error && (
          <>
            <p className="mt-3 text-sm font-semibold text-navy dark:text-white">{summary(report)}</p>
            {report.left.length > 0 && (
              <ul className="mt-2 space-y-1 text-sm text-ink dark:text-slate-200">
                {report.left.map((l) => <li key={l.orderId}><span className="break-all font-mono text-xs">{l.orderId}</span>: {WHY[l.reason]}</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
