import { useRouter } from "next/router";
import { useState } from "react";
import { ConfirmDialog, apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerInput, sellerLabel, sellerPrimaryBtn, sellerQuietBtn } from "@/components/market/seller-ui";
import { CARRIERS, checkShipment, type CarrierChoice } from "@/lib/market/fulfilment-core";

const base = (id: string) => "/api/market/seller/orders/" + encodeURIComponent(id);

/** Runs one of the order calls and reloads the page on success, so what's shown comes from the server. */
function useOrderCall(id: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(path: string, body: unknown = {}): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await apiRequest(base(id) + path, { method: "POST", body });
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    else setError(res.error);
    setBusy(false);
    return res.ok;
  }
  return { busy, error, setError, run };
}

export function AcceptButton({ id }: { id: string }) {
  const { busy, error, run } = useOrderCall(id);
  return (
    <div>
      <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => run("/accept")} data-testid="accept-order">{busy ? "Accepting..." : "Accept this order"}</button>
      <p className="mt-2 text-xs text-ink-soft">Accepting lets the buyer know you&apos;re getting it ready. You can skip it and go straight to shipping.</p>
      {error && <FormMessage ok={false}>{error}</FormMessage>}
    </div>
  );
}

/** Asks for a reason, then refunds the buyer. It can't be undone, so it says what will happen first. */
export function CancelOrder({ id, carriesCardFee }: { id: string; carriesCardFee: boolean }) {
  const { busy, error, setError, run } = useOrderCall(id);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div>
      <button type="button" className={sellerQuietBtn} disabled={busy} onClick={() => { setError(null); setOpen(true); }} data-testid="cancel-order">Cancel this order</button>
      <ConfirmDialog
        open={open} title="Cancel this order?" confirmLabel="Cancel and refund" tone="danger" busy={busy} error={error} confirmDisabled={reason.trim().length < 5}
        onConfirm={async () => { if (await run("/cancel", { reason })) setOpen(false); }} onCancel={() => setOpen(false)}
      >
        <p>The buyer gets back everything they paid you for this order, shipping included, and we&apos;ll email them. The items go back in stock. You can&apos;t undo this.</p>
        {carriesCardFee && <p>Stripe keeps its card fee on a refund, so that comes out of your next payout.</p>}
        <label className="block">
          <span className={sellerLabel}>Why are you canceling?</span>
          <textarea className={sellerInput} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} />
          <span className="mt-1 block text-xs">Only our team sees this.</span>
        </label>
      </ConfirmDialog>
    </div>
  );
}

/** For shipping, and for fixing the details afterwards. */
export function TrackingForm({ id, initial, mode }: { id: string; initial: { carrier: CarrierChoice; otherCarrier: string; trackingNumber: string }; mode: "ship" | "correct" }) {
  const { busy, error, setError, run } = useOrderCall(id);
  const [carrier, setCarrier] = useState<string>(initial.carrier);
  const [other, setOther] = useState(initial.otherCarrier);
  const [tracking, setTracking] = useState(initial.trackingNumber);
  const [saved, setSaved] = useState(false);
  const ship = mode === "ship";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const body = { carrier, otherCarrier: carrier === "Other" ? other : null, trackingNumber: tracking };
    const check = checkShipment(body);
    if (!check.ok) return setError(check.error);
    setSaved(await run(ship ? "/ship" : "/tracking", body));
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate data-testid={ship ? "ship-form" : "tracking-form"}>
      <div>
        <label htmlFor="carrier" className={sellerLabel}>Carrier</label>
        <select id="carrier" className={sellerInput} value={carrier} onChange={(e) => setCarrier(e.target.value)} disabled={busy}>
          {CARRIERS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      {carrier === "Other" && (
        <div>
          <label htmlFor="other-carrier" className={sellerLabel}>Carrier name</label>
          <input id="other-carrier" className={sellerInput} value={other} onChange={(e) => setOther(e.target.value)} maxLength={40} disabled={busy} autoComplete="off" />
        </div>
      )}
      <div>
        <label htmlFor="tracking-number" className={sellerLabel}>Tracking number</label>
        <input id="tracking-number" className={sellerInput} value={tracking} onChange={(e) => setTracking(e.target.value)} maxLength={60} disabled={busy} autoComplete="off" spellCheck={false} />
      </div>
      <button type="submit" className={sellerPrimaryBtn} disabled={busy}>{busy ? "Saving..." : ship ? "Mark as shipped" : "Save tracking details"}</button>
      <div aria-live="polite">
        {error && <FormMessage ok={false}>{error}</FormMessage>}
        {saved && !error && !ship && <FormMessage ok>Saved. The buyer can see the new details.</FormMessage>}
      </div>
    </form>
  );
}
