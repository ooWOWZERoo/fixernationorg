import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { AutoDeliveryReport } from "@/lib/market/auto-delivery";

function summary(r: AutoDeliveryReport): string {
  if (r.checked === 0 && r.held === 0 && r.failed === 0) return "Nothing is due.";
  const parts = [r.delivered + (r.delivered === 1 ? " order marked as delivered" : " orders marked as delivered")];
  if (r.held > 0) parts.push(r.held + (r.held === 1 ? " is on hold, so it was left alone" : " are on hold, so they were left alone"));
  if (r.failed > 0) parts.push(r.failed + (r.failed === 1 ? " order couldn't be saved" : " orders couldn't be saved") + " and will be tried again");
  return parts.join(", ") + "." + (r.more ? " There may be more, so run it again." : "");
}

export function AutoDeliveryPanel() {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<AutoDeliveryReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    const res = await apiRequest<AutoDeliveryReport>("/api/admin/market/auto-delivery", { method: "POST" });
    setBusy(false);
    if (res.ok) setReport(res.data);
    else setError(res.error);
  }

  return (
    <section aria-labelledby="auto-delivery-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6" data-testid="auto-delivery-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="auto-delivery-title" className="font-display text-2xl font-normal text-navy dark:text-white">Automatic delivery</h2>
        <button type="button" onClick={run} disabled={busy} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
          {busy ? "Running..." : "Run now"}
        </button>
      </div>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        A shipped order is marked delivered once the &quot;Automatic delivery&quot; number of days above has passed, unless the buyer pressed &quot;I received it&quot; first. That starts the seller&apos;s payout wait. Orders with a payout hold are skipped, and nothing here calls Stripe.
      </p>
      <div role="status">
        {error && <p className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
        {report && !error && <p className="mt-3 text-sm font-semibold text-navy dark:text-white">{summary(report)}</p>}
      </div>
    </section>
  );
}
