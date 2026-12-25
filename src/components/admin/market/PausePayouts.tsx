import { useState } from "react";
import { ConfirmDialog, apiRequest, fmtDateTime, inputCls, labelCls, primaryBtn, quietBtn } from "@/components/admin/market/ui";
import type { PauseState } from "@/lib/market/payout-pause";

/** Asks why, then pauses every payout or starts them again. The server checks again that this is a Super Admin. */
export function PausePayouts({ paused, onDone }: { paused: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/admin/market/payouts/pause", { method: "POST", body: { paused: !paused, reason } });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setOpen(false);
    setReason("");
    onDone();
  }

  return (
    <>
      <button type="button" className={paused ? primaryBtn : quietBtn} onClick={() => { setError(null); setOpen(true); }} data-testid="pause-payouts">{paused ? "Start payouts again" : "Pause payouts"}</button>
      <ConfirmDialog open={open} title={paused ? "Start payouts again?" : "Pause all payouts?"} confirmLabel={paused ? "Start payouts" : "Pause payouts"} tone={paused ? "primary" : "danger"} busy={busy} error={error} confirmDisabled={reason.trim().length < 5} onConfirm={confirm} onCancel={() => setOpen(false)}>
        {paused
          ? <p>Sellers are paid with the next daily run if a payout day has passed. Reserves whose time is up are released then too.</p>
          : <p>No seller is paid and no reserve is released until a Super Admin starts payouts again. Refunds still work, and so does taking money back from a seller.</p>}
        <label className="block">
          <span className={labelCls}>Why?</span>
          <textarea className={`${inputCls} dark:bg-slate-900`} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
        </label>
      </ConfirmDialog>
    </>
  );
}

export function PausedNotice({ pause }: { pause: PauseState }) {
  return (
    <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100" data-testid="payouts-paused">
      <p className="font-bold">Payouts are paused</p>
      <p className="mt-1">
        {pause.since ? "Since " + fmtDateTime(pause.since) + (pause.by ? ", by " + pause.by : "") + "." : "We don't have a record of who paused them."}
        {pause.reason && " Reason: " + pause.reason}
      </p>
      <p className="mt-1">No seller is paid and no reserve is released. Refunds still work.</p>
    </div>
  );
}
