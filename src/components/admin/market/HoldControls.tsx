import { useState } from "react";
import { ConfirmDialog, apiRequest, inputCls, labelCls, quietBtn } from "@/components/admin/market/ui";
import { REVIEW_RELEASE_WARNING } from "@/lib/market/order-text";

type HoldAction = { action: "place"; subOrderId: string } | { action: "release"; holdId: string } | { action: "finish_review"; orderId: string };

/** A button that asks why, then does it. `review` adds the warning about paying the seller, with a box to tick. The server checks again that this is a Super Admin. */
function NoteAction({ label, title, confirmLabel, body, review = false, onDone, children }: { label: string; title: string; confirmLabel: string; body: HoldAction; review?: boolean; onDone: () => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/admin/market/holds", { method: "POST", body: { ...body, note, ...(review ? { confirmed } : {}) } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    setNote("");
    setConfirmed(false);
    onDone();
  }

  return (
    <>
      <button type="button" className={quietBtn} onClick={() => { setError(null); setConfirmed(false); setOpen(true); }}>{label}</button>
      <ConfirmDialog open={open} title={title} confirmLabel={confirmLabel} busy={busy} error={error} confirmDisabled={note.trim().length < 5 || (review && !confirmed)} onConfirm={confirm} onCancel={() => setOpen(false)}>
        {children}
        {review && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="review-warning">
            <p className="font-semibold">{REVIEW_RELEASE_WARNING}</p>
            <label className="mt-3 flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={busy} data-testid="review-confirm" />
              <span>I checked Stripe, and it&apos;s fine to pay the seller in full.</span>
            </label>
          </div>
        )}
        <label className="block">
          <span className={labelCls}>Why?</span>
          <textarea className={`${inputCls} dark:bg-slate-900`} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy} />
        </label>
      </ConfirmDialog>
    </>
  );
}

export function PlaceHold({ subOrderId, shop, onDone }: { subOrderId: string; shop: string; onDone: () => void }) {
  return (
    <NoteAction label="Hold payout" title={"Hold the payout to " + shop + "?"} confirmLabel="Hold payout" body={{ action: "place", subOrderId }} onDone={onDone}>
      <p>The seller won&apos;t be paid for this order until a Super Admin releases the hold. A shipped order won&apos;t be marked as delivered automatically either.</p>
    </NoteAction>
  );
}

export function ReleaseHold({ hold, onDone }: { hold: { id: string; reason: string }; onDone: () => void }) {
  return (
    <NoteAction label="Release" title="Release this hold?" confirmLabel="Release hold" body={{ action: "release", holdId: hold.id }} review={hold.reason === "SELLER_REVIEW"} onDone={onDone}>
      {hold.reason === "CHARGEBACK"
        ? <p>This goes away by itself once the dispute is over and in our ledger. If you release it now, the seller can be paid while the bank still has the money.</p>
        : <p>Any other hold on this order stays. If this was the last one, the seller is paid with the next payouts.</p>}
    </NoteAction>
  );
}

export function FinishReview({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  return (
    <NoteAction label="Finish review" title="Finish reviewing this order?" confirmLabel="Finish review" body={{ action: "finish_review", orderId }} review onDone={onDone}>
      <p>This clears the note and releases every review hold on the order. Holds for a dispute, or ones an admin placed, stay where they are. If a seller canceled and the buyer is still owed the refund, that part of the review stays open too.</p>
    </NoteAction>
  );
}
