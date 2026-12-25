import Link from "next/link";
import { useSession } from "next-auth/react";
import { useId, useState } from "react";
import { FOCUS } from "@/components/market/Storefront";
import { DETAILS_MAX, REASON_LABEL, REPORT_REASONS, type ReportReason } from "@/lib/market/report-rules";

/** "Report this listing" at the foot of a listing page. Signed-in people only; the seller never learns who sent it. */
export function ReportListing({ slug }: { slug: string }) {
  const { status } = useSession();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason | "">("");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState<string | null>(null);

  if (thanks) {
    return <p role="status" data-testid="report-thanks" className="mt-12 max-w-3xl rounded-lg bg-cream-panel px-4 py-3 text-ink">{thanks}</p>;
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!reason) return setError("Pick the reason that fits best.");
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/market/listings/" + encodeURIComponent(slug) + "/report", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason, details: details.trim() || undefined }),
      });
      const j = (await r.json().catch(() => ({}))) as { message?: string; error?: string };
      if (r.ok && j.message) setThanks(j.message);
      else setError(j.error ?? "That didn't go through. Try again in a moment.");
    } catch {
      setError("We couldn't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby={uid + "-h"} className="mt-12 max-w-3xl border-t border-ink-soft/20 pt-6">
      <h2 id={uid + "-h"} className="sr-only">Report this listing</h2>
      {status !== "authenticated" ? (
        <p className="text-sm text-ink-soft">
          Something wrong with this listing? <Link href={"/signin?callbackUrl=" + encodeURIComponent("/market/l/" + slug)} className={"font-semibold text-navy underline underline-offset-2 " + FOCUS}>Sign in to report it</Link>.
        </p>
      ) : !open ? (
        <button type="button" data-testid="report-open" onClick={() => setOpen(true)} className={"text-sm font-semibold text-navy underline underline-offset-2 " + FOCUS}>Report this listing</button>
      ) : (
        <form onSubmit={send} noValidate aria-label="Report this listing" className="space-y-4" data-testid="report-form">
          <fieldset disabled={busy}>
            <legend className="text-sm font-bold text-navy">What's wrong with it?</legend>
            <div className="mt-2 space-y-2">
              {REPORT_REASONS.map((r) => (
                <label key={r} className="flex items-start gap-2 text-ink">
                  <input type="radio" name={uid + "-reason"} value={r} checked={reason === r} onChange={() => setReason(r)} className="mt-1" />
                  <span>{REASON_LABEL[r]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor={uid + "-details"} className="block text-sm font-bold text-navy">Anything we should know? {reason === "OTHER" ? "" : "(optional)"}</label>
            <textarea
              id={uid + "-details"} rows={4} maxLength={DETAILS_MAX} value={details} onChange={(e) => setDetails(e.target.value)} disabled={busy}
              className={"mt-1 w-full rounded-lg border border-ink-soft/50 bg-white px-3 py-2 text-base text-ink " + FOCUS}
            />
            <p className="mt-1 text-xs text-ink-soft">The seller won't see your name. A person at Fixer Nation reads every report.</p>
          </div>
          {error && <p role="alert" className="text-sm font-semibold text-red-700">{error}</p>}
          <div className="flex flex-wrap gap-3">
            <button type="submit" disabled={busy} className={"rounded-lg bg-navy px-4 py-2 text-sm font-bold text-white hover:bg-navy-dark disabled:opacity-60 " + FOCUS}>{busy ? "Sending..." : "Send report"}</button>
            <button type="button" disabled={busy} onClick={() => setOpen(false)} className={"rounded-lg border border-navy/20 px-4 py-2 text-sm font-semibold text-navy " + FOCUS}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
