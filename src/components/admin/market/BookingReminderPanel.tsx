import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import type { ReminderReport } from "@/lib/market/booking-reminders";

export function reminderText(r: ReminderReport): string {
  if (r.off) return "The marketplace or bookings are off, so no reminders were sent.";
  const parts: string[] = [];
  if (r.reminded > 0) parts.push("Reminded both sides of " + r.reminded + (r.reminded === 1 ? " booking." : " bookings."));
  if (r.asked > 0) parts.push("Asked the seller how " + r.asked + (r.asked === 1 ? " booking" : " bookings") + " went.");
  if (r.failed > 0) parts.push(r.failed + " couldn't be saved and will be tried again.");
  if (r.more) parts.push("There are more, so run it again.");
  return parts.length > 0 ? parts.join(" ") : "No reminders are due.";
}

export function BookingReminderPanel() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run() {
    setBusy(true);
    const res = await apiRequest<ReminderReport>("/api/admin/market/bookings/remind", { method: "POST" });
    setBusy(false);
    setResult(res.ok ? { ok: true, text: reminderText(res.data) } : { ok: false, text: res.error });
  }

  return (
    <section aria-labelledby="booking-reminder-title" className="mt-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6" data-testid="booking-reminder-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="booking-reminder-title" className="font-display text-2xl font-normal text-navy dark:text-white">Booking reminders</h2>
        <button type="button" onClick={run} disabled={busy} className="rounded-lg border border-navy/15 px-3 py-1.5 text-xs font-bold text-navy hover:bg-cream-panel disabled:opacity-60 dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">
          {busy ? "Running..." : "Run now"}
        </button>
      </div>
      <p className="mt-2 max-w-3xl text-sm text-ink-soft dark:text-slate-300">
        The buyer and the seller&apos;s owner and managers get one reminder before a booking starts. The morning after, the seller&apos;s side is asked once how it went if nobody has said yet. This checks every hour by itself, and stops while the marketplace or bookings are off.
      </p>
      <div role="status">
        {result && <p className={"mt-3 text-sm font-semibold " + (result.ok ? "text-navy dark:text-white" : "text-red-700 dark:text-red-300")}>{result.text}</p>}
      </div>
    </section>
  );
}
