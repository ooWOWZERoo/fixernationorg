import { useRouter } from "next/router";
import { useState } from "react";
import { apiRequest } from "@/components/admin/market/ui";
import { FormMessage } from "@/components/dashboard/parts";
import { sellerQuietBtn } from "@/components/market/seller-ui";

/** The buyer says this seller's part arrived. The page reloads, so what it shows comes from the server. */
export function BuyerReceivedButton({ orderId, subOrderId }: { orderId: string; subOrderId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function press() {
    setBusy(true);
    setError(null);
    const res = await apiRequest("/api/market/orders/" + encodeURIComponent(orderId) + "/received", { method: "POST", body: { subOrderId } });
    if (res.ok) await router.replace(router.asPath, undefined, { scroll: false });
    else setError(res.error);
    setBusy(false);
  }

  return (
    <div className="mt-3">
      <button type="button" className={sellerQuietBtn} onClick={press} disabled={busy} data-testid="received-button">{busy ? "Saving..." : "I received it"}</button>
      <p className="mt-2 text-xs text-ink-soft">Press this once your order arrives. If you don&apos;t, we&apos;ll mark it delivered for you after a while.</p>
      <div aria-live="polite">{error && <FormMessage ok={false}>{error}</FormMessage>}</div>
    </div>
  );
}
