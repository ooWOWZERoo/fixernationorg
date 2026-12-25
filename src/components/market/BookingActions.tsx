// The buttons on a booking, for its buyer and for the seller. The server decides what each may do and checks again when it's pressed.
import { useRouter } from "next/router";
import { useState } from "react";
import { ConfirmDialog, apiRequest, fmtCents } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import type { BuyerBooking, SellerBookings } from "@/lib/market/booking-views";

type Dialog = "cancel" | "complete" | "no-show" | null;

/** Runs a call and reloads the page, so what's shown comes from the server. A failure stays on screen. */
function useBookingCall(base: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Dialog>(null);
  const show = (d: Dialog) => {
    setError(null);
    setOpen(d);
  };
  async function run(path: string, body: unknown = {}): Promise<void> {
    setBusy(true);
    setError(null);
    const r = await apiRequest(base + path, { method: "POST", body });
    if (r.ok) {
      await router.replace(router.asPath, undefined, { scroll: false });
      setOpen(null);
    } else setError(r.error);
    setBusy(false);
  }
  return { router, busy, setBusy, error, setError, open, show, run };
}

export function BuyerBookingActions({ booking: b }: { booking: BuyerBooking }) {
  const base = "/api/market/bookings/" + encodeURIComponent(b.id);
  const { router, busy, setBusy, error, setError, open, show, run } = useBookingCall(base);

  async function pay() {
    setBusy(true);
    setError(null);
    const r = await apiRequest<{ url: string } | { paid: true }>(base + "/pay-balance", { method: "POST", body: {} });
    if (!r.ok) setError(r.error);
    else if ("url" in r.data) return window.location.assign(r.data.url);
    else await router.replace(router.asPath, undefined, { scroll: false });
    setBusy(false);
  }

  const { can } = b;
  if (!can.pay && !can.confirm && !can.cancel) return null;
  return (
    <div className="mt-4" data-testid="booking-actions">
      <div className="flex flex-wrap gap-2">
        {can.pay && <button type="button" className={sellerPrimaryBtn} disabled={busy} onClick={pay} data-testid="pay-balance">{busy ? "Opening..." : "Pay the balance, " + fmtCents(b.balanceCents)}</button>}
        {can.confirm && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => run("/confirm")} data-testid="confirm-done">{busy ? "Saving..." : "Confirm the work is done"}</button>}
        {can.cancel && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => show("cancel")} data-testid="cancel-booking">Cancel this booking</button>}
      </div>
      {can.confirm && <p className="mt-2 text-xs text-ink-soft">You don&apos;t have to. It tells {b.seller} you&apos;re happy with the work.</p>}
      <div aria-live="polite">{error && open === null && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}</div>
      <ConfirmDialog
        open={open === "cancel"} title="Cancel this booking?" confirmLabel={can.cancel === "free" ? "Cancel and get my deposit back" : "Cancel and lose my deposit"} tone="danger" busy={busy} error={error}
        onConfirm={() => run("/cancel", { expected: can.cancel === "free" ? "refund" : "deposit_kept" })} onCancel={() => show(null)}
      >
        {can.cancel === "free"
          ? <p>You&apos;ll get {fmtCents(b.backCents)} back on the card you paid with. The time goes back to {b.seller}, so someone else can take it. You can&apos;t undo this.</p>
          : <p>Free cancellation ended on {b.freeUntil}. If you cancel now, {b.seller} keeps your deposit of {fmtCents(b.depositCents)}. You can&apos;t undo this.</p>}
      </ConfirmDialog>
    </div>
  );
}

type SellerBooking = SellerBookings["bookings"][number];

/** `manages` is for the owner and managers. Staff can only mark the work as done. */
export function SellerBookingActions({ booking: b, manages }: { booking: SellerBooking; manages: boolean }) {
  const { busy, error, open, show, run } = useBookingCall("/api/market/seller/bookings/" + encodeURIComponent(b.id));
  const [reason, setReason] = useState("");
  const { complete } = b.can;
  const noShow = b.can.noShow && manages, cancel = b.can.cancel && manages;
  if (!complete && !noShow && !cancel) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2" data-testid="seller-booking-actions">
      {complete && <button type="button" className={sellerPrimaryBtn} disabled={busy} onClick={() => show("complete")} data-testid="complete-booking">Mark as done</button>}
      {noShow && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => show("no-show")} data-testid="no-show">The buyer wasn&apos;t there</button>}
      {cancel && <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => show("cancel")} data-testid="seller-cancel-booking">Cancel this booking</button>}

      <ConfirmDialog open={open === "complete"} title="Is the work done?" confirmLabel="Mark as done" busy={busy} error={error} onConfirm={() => run("/complete")} onCancel={() => show(null)}>
        {b.balanceCents > 0
          ? <p>We&apos;ll ask the buyer to pay the other {fmtCents(b.balanceCents)}. You can be paid once that&apos;s in and your payout wait is over.</p>
          : <p>The buyer has paid in full, so your payout wait starts now.</p>}
        <p>You can&apos;t undo this or cancel the booking afterwards.</p>
      </ConfirmDialog>
      <ConfirmDialog open={open === "no-show"} title="Was the buyer not there?" confirmLabel="Mark as missed" tone="danger" busy={busy} error={error} onConfirm={() => run("/no-show")} onCancel={() => show(null)}>
        <p>You keep the {fmtCents(b.depositCents)} deposit, less our share of the fee, and the buyer isn&apos;t asked for the rest. We&apos;ll tell them. You can&apos;t undo this.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={open === "cancel"} title="Cancel this booking?" confirmLabel="Cancel and refund" tone="danger" busy={busy} error={error} confirmDisabled={reason.trim().length < 5}
        onConfirm={() => run("/cancel", { reason })} onCancel={() => show(null)}
      >
        <p>The buyer gets back everything they paid, and we&apos;ll email them. You can&apos;t undo this.</p>
        {b.carriesCardFee && <p>Stripe keeps its card fee on a refund, so that comes out of your next payout.</p>}
        <label className="block">
          <span className={sellerLabel}>Why are you canceling?</span>
          <textarea className={sellerInput} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
          <span className="mt-1 block text-xs">Only our team sees this.</span>
        </label>
      </ConfirmDialog>
    </div>
  );
}
