import { useRouter } from "next/router";
import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerQuietBtn } from "@/components/market/seller-ui";

/** Test sites only: stands in for Stripe's payment page. `page` is where the buyer comes back to. */
export function SimulatePayment({ orderId, page }: { orderId: string; page: string }) {
  const router = useRouter();
  const [feePending, setFeePending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pay() {
    setBusy(true);
    setError(null);
    const r = await apiRequest("/api/market/orders/" + encodeURIComponent(orderId) + "/simulate-payment", { method: "POST", body: { feePending } });
    if (r.ok) await router.replace(page + "?checkout=success");
    else setError(r.error);
    setBusy(false);
  }

  return (
    <div className="mt-5 rounded-xl border border-dashed border-violet-300 bg-violet-50 p-4" data-testid="simulate-payment">
      <h2 className="font-bold text-violet-950">This is a test order</h2>
      <p className="mt-1 text-sm text-violet-950">There&apos;s no real payment page here. This button acts as if you paid by card. No money moves.</p>
      <label className="mt-3 flex items-start gap-2 text-sm text-violet-950">
        <input type="checkbox" className="mt-0.5" checked={feePending} onChange={(e) => setFeePending(e.target.checked)} />
        Leave the Stripe fee pending, as it often is for the first hour
      </label>
      <button type="button" className={sellerQuietBtn + " mt-3"} onClick={pay} disabled={busy}>{busy ? "Paying..." : "Simulate payment"}</button>
      {error && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}
    </div>
  );
}
