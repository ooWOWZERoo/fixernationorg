import { FOCUS } from "@/components/market/Storefront";
import type { PublicQuoteTotals } from "@/lib/market/checkout-core";
import { formatCents } from "@/lib/market/terms-form";

export const cartCard = "rounded-2xl border border-navy/10 bg-white p-5 sm:p-6";
export const cartPrimary =
  "block w-full rounded-lg bg-amber px-5 py-3 text-center text-base font-bold text-navy-dark no-underline hover:bg-amber-dark disabled:cursor-not-allowed disabled:bg-cream-panel disabled:text-ink-soft " + FOCUS;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-ink">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

/** The money part of a quote. `taxNote` says what happens with sales tax, which isn't in the total. */
export function QuoteTotals({ totals, taxNote }: { totals: PublicQuoteTotals; taxNote: string }) {
  return (
    <div>
      <dl>
        <Row label="Items" value={formatCents(totals.subtotalCents)} />
        {totals.shipping.map((s, i) => <Row key={i} label={"Shipping from " + s.sellerName} value={s.cents === 0 ? "Free" : formatCents(s.cents)} />)}
        {totals.discountCents > 0 && <Row label="Discount" value={"-" + formatCents(totals.discountCents)} />}
        <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-navy/10 pt-3 text-navy">
          <dt className="font-bold">Total before tax</dt>
          <dd className="font-display text-3xl tabular-nums">{formatCents(totals.totalCents)}</dd>
        </div>
      </dl>
      <p className="mt-2 text-sm text-ink-soft">{taxNote}</p>
    </div>
  );
}

export const taxNoteFor = (automaticTax: boolean) =>
  automaticTax ? "Stripe works out sales tax from your address on the payment page." : "Sales tax isn't being worked out yet, so none is added.";
