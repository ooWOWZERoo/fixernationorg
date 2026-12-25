import { useState } from "react";
import { ConfirmDialog, apiRequest, inputCls, labelCls, quietBtn } from "@/components/admin/market/ui";

type HoldAction = { action: "place"; subOrderId: string } | { action: "release"; holdId: string } | { action: "finish_review"; orderId: string };

/** A button that asks why, then does it. The server checks again that this is a Super Admin. */
function NoteAction({ label, title, confirmLabel, body, onDone, children }: { label: string; title: string; confirmLabel: string; body: HoldAction; onDone: () => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/admin/market/holds", { method: "POST", body: { ...body, note } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    setNote("");
    onDone();
  }

  return (
    <>
      <button type="button" className={quietBtn} onClick={() => { setError(null); setOpen(true); }}>{label}</button>
      <ConfirmDialog open={open} title={title} confirmLabel={confirmLabel} busy={busy} error={error} confirmDisabled={note.trim().length < 5} onConfirm={confirm} onCancel={() => setOpen(false)}>
        {children}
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
    <NoteAction label="Release" title="Release this hold?" confirmLabel="Release hold" body={{ action: "release", holdId: hold.id }} onDone={onDone}>
      {hold.reason === "CHARGEBACK"
        ? <p>Only release this once the dispute is closed in Stripe. After that the seller can be paid, and this order can be refunded.</p>
        : <p>Any other hold on this order stays. If this was the last one, the seller is paid with the next payouts.</p>}
    </NoteAction>
  );
}

export function FinishReview({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  return (
    <NoteAction label="Finish review" title="Finish reviewing this order?" confirmLabel="Finish review" body={{ action: "finish_review", orderId }} onDone={onDone}>
      <p>This clears the note and releases every review hold on the order. Holds for a dispute, or ones an admin placed, stay where they are.</p>
    </NoteAction>
  );
}
