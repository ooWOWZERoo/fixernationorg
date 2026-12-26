import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { CaseSweepReport } from "@/lib/market/cases";

export function caseSweepText(r: CaseSweepReport): string {
  if (r.off) return "The marketplace is off, so no cases were checked.";
  if (r.due === 0 && r.reminded === 0 && r.failed === 0) return "No case is overdue.";
  const parts = r.due === 0 ? [] : [r.escalated + (r.escalated === 1 ? " case was" : " cases were") + " sent to our team."];
  if (r.reminded > 0) parts.push(r.reminded + (r.reminded === 1 ? " returned item is" : " returned items are") + " still waiting for a decision, and admins were reminded.");
  if (r.failed > 0) parts.push(r.failed + " couldn't be saved and will be tried again.");
  if (r.more) parts.push("There are more, so run it again.");
  return parts.join(" ");
}

export function CaseSweepPanel() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    setBusy(true);
    const res = await apiRequest<CaseSweepReport>("/api/admin/market/cases/sweep", { method: "POST" });
    setBusy(false);
    setResult(res.ok ? { ok: true, text: caseSweepText(res.data) } : { ok: false, text: res.error });
  }

  return (
    <section aria-labelledby="case-sweep-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6" data-testid="case-sweep-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="case-sweep-title" className="font-display text-2xl font-normal text-navy dark:text-white">Overdue cases</h2>
        <button type="button" onClick={run} disabled={busy} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
          {busy ? "Running..." : "Run now"}
        </button>
      </div>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        When a seller doesn&apos;t answer a buyer&apos;s case in time, it goes to our team. This checks every hour by itself. Admins also get one reminder when a returned item has waited too long for a decision. Nobody is refunded automatically, and payout holds stay where they are.
      </p>
      <div role="status">
        {result && <p className={"mt-3 text-sm font-semibold " + (result.ok ? "text-navy dark:text-white" : "text-red-700 dark:text-red-300")}>{result.text}</p>}
      </div>
    </section>
  );
}
