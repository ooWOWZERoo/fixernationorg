import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { useState } from "react";
import type { GetServerSideProps } from "next";
import { FormMessage, StatusChip } from "@/components/dashboard/parts";
import {
  ErrorState, MarketFlagBanner, MarketHeader, SimulatedBadge, apiRequest, cardCls, fmtCents, fmtDate, fmtDateTime, primaryBtn, quietBtn, tdCls, thCls, useApi,
} from "@/components/admin/market/ui";
import { FinishReview, PlaceHold, ReleaseHold } from "@/components/admin/market/HoldControls";
import { RefundPanel } from "@/components/admin/market/RefundPanel";
import { AdminLayout } from "@/components/layout/AdminLayout";
import { loadMarketAdminBase, type MarketAdminBase } from "@/lib/market/admin-page";
import { bookingDay, bookingStatusText, bookingTime, dueText } from "@/lib/market/booking-text";
import { adminChargebackPath, chargebackStatusText, reasonText } from "@/lib/market/chargeback-text";
import type { OrderCheck } from "@/lib/market/order-check";
import { DELIVERED_BY_TEXT, HOLD_TEXT, TRANSFER_TEXT, emailText, holdRefText, isRefundOnly, journalText, noCommissionText, orderStatusText, partStatusText, paymentText } from "@/lib/market/order-text";
import type { AdminOrder } from "@/lib/market/order-views";
import type { NextPageWithLayout } from "@/types/next";

const h2Cls = "font-display text-xl font-normal text-slate-900 dark:text-slate-100";
const mutedCls = "text-sm text-slate-500 dark:text-slate-300";
const tableCls = "w-full min-w-[56rem] text-sm";
const numCls = `${tdCls} whitespace-nowrap text-right tabular-nums`;

const AdminOrderPage: NextPageWithLayout<MarketAdminBase> = ({ market, isSuper }) => {
  const router = useRouter();
  const id = typeof router.query.id === "string" ? router.query.id : null;
  const url = id && "/api/admin/market/orders/" + encodeURIComponent(id);
  const { state, reload } = useApi<{ order: AdminOrder; canSimulate: boolean }>(url);

  return (
    <div>
      <Head><title>Marketplace order | Admin</title></Head>
      <MarketFlagBanner market={market} />
      <MarketHeader current="/admin/market/orders" title="Order" intro="What was bought, what was paid and who is owed what. You can mark a shipped order as delivered here. Super Admins can also refund the buyer, and hold or release payouts." />
      {state.status === "loading" && <p className={mutedCls}>Loading...</p>}
      {state.status === "error" && <ErrorState message={state.error} onRetry={reload} />}
      {state.status === "ready" && url && (
        <div className="space-y-6">
          <Summary order={state.data.order} url={url} isSuper={isSuper} reload={reload} />
          {state.data.order.chargebacks.length > 0 && <Disputes order={state.data.order} />}
          {state.data.order.notifications.length > 0 && <UnsentEmails order={state.data.order} url={url} reload={reload} />}
          {state.data.canSimulate && <Simulate order={state.data.order} url={url} reload={reload} />}
          {state.data.order.subOrders.map((s) => <Part key={s.id} part={s} url={url} isSuper={isSuper} paid={state.data.order.payments.some((p) => p.status === "PAID")} reload={reload} />)}
          <RefundPanel order={state.data.order} url={url} isSuper={isSuper} reload={reload} />
          <Payments order={state.data.order} />
          <Ledger journals={state.data.order.journals} />
        </div>
      )}
    </div>
  );
};

function Disputes({ order: o }: { order: AdminOrder }) {
  return (
    <section className={cardCls} aria-labelledby="disputes-title" data-testid="order-disputes">
      <h2 id="disputes-title" className={h2Cls}>Bank disputes</h2>
      <ul className="mt-3 space-y-2 text-sm">
        {o.chargebacks.map((c) => {
          const s = chargebackStatusText(c);
          return (
            <li key={c.id} className="flex flex-wrap items-center gap-2">
              <StatusChip tone={s.tone}>{s.text}</StatusChip>
              <Link href={adminChargebackPath(c.id)} className="font-semibold text-navy underline underline-offset-2 dark:text-sky-200">{fmtCents(c.amountCents)}, {reasonText(c.reason)}</Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function checkResult(r: OrderCheck): string {
  if (r.payment === "nothing_to_check") return "This order never got a Stripe checkout, so there's nothing to check.";
  if (r.payment === "not_paid") return "Stripe says this checkout hasn't been paid.";
  if (r.payment === "not_charged") return "Stripe finished this checkout without charging anything, so the order is canceled.";
  if (r.fee === "pending") return "Stripe hasn't worked out its fee yet. That can take an hour. Try again later.";
  if (r.payment === "already_paid") return r.fee === "settled" ? "The fee is settled." : "The payment and its fee are both recorded.";
  return "We found the payment at Stripe and recorded it.";
}

function Summary({ order: o, url, isSuper, reload }: { order: AdminOrder; url: string; isSuper: boolean; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const status = orderStatusText(o.status, o.late);
  const isBooking = o.subOrders.some((s) => s.booking);
  const reviews = o.subOrders.flatMap((s) => s.holds.filter((h) => h.reason === "SELLER_REVIEW" && !h.releasedAt).map((h) => needsRefund(s, h)));
  // With nothing else to review, a refund is the only way to finish it.
  const refundOnly = reviews.length > 0 && reviews.every(Boolean);
  const latest = o.payments[o.payments.length - 1];
  const label = !latest ? null : latest.status === "PAID" ? (latest.processingFeeCents === null ? "Settle fee" : null) : "Check with Stripe";

  async function check() {
    setBusy(true);
    setResult(null);
    const r = await apiRequest<OrderCheck>(url + "/check", { method: "POST" });
    setResult(r.ok ? { ok: true, text: checkResult(r.data) } : { ok: false, text: r.error });
    setBusy(false);
    // Also when it failed: a payment that doesn't match leaves a note on the order.
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="order-title" data-testid="admin-order-summary">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <StatusChip tone={status.tone}>{status.text}</StatusChip>
            {o.simulated && <SimulatedBadge />}
          </p>
          <h2 id="order-title" className="mt-2 break-all font-mono text-sm text-slate-700 dark:text-slate-200">{o.id}</h2>
          <p className={`${mutedCls} mt-1`}>
            {o.buyer.name ? o.buyer.name + ", " : ""}{o.buyer.email}. Placed {fmtDateTime(o.createdAt)}{o.paidAt && ", paid " + fmtDateTime(o.paidAt)}.
          </p>
        </div>
        <div className="text-right">
          <p className="font-display text-4xl tabular-nums text-slate-900 dark:text-white">{fmtCents(o.totalCents)}</p>
          <p className={mutedCls}>
            {fmtCents(o.subtotalCents)} {isBooking ? "full price" : "items"}{!isBooking && ", " + fmtCents(o.shippingCents) + " shipping"}{o.discountCents > 0 && ", " + fmtCents(o.discountCents) + " off" + (o.promoCode ? " with " + o.promoCode : "")}{o.taxCents > 0 && ", " + fmtCents(o.taxCents) + " tax"}
          </p>
        </div>
      </div>
      {o.reviewReason && (
        <div role="note" data-testid="review-reason" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-bold">This order needs a look</p>
          {o.reviewReason.split("\n").map((line) => <p key={line} className="mt-1">{line}</p>)}
          {isSuper && !refundOnly && <div className="mt-3"><FinishReview orderId={o.id} onDone={reload} /></div>}
        </div>
      )}
      {label && <button type="button" className={`${quietBtn} mt-4`} onClick={check} disabled={busy}>{busy ? "Asking Stripe..." : label}</button>}
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
    </section>
  );
}

function UnsentEmails({ order: o, url, reload }: { order: AdminOrder; url: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function retry() {
    setBusy(true);
    setResult(null);
    const r = await apiRequest<{ sent: number; failed: number }>(url + "/notifications", { method: "POST" });
    if (!r.ok) setResult({ ok: false, text: r.error });
    else if (r.data.failed > 0) setResult({ ok: false, text: "Some emails still didn't go out. Check that email is working, then try again." });
    else if (r.data.sent === 0) setResult({ ok: true, text: "Those emails are being sent right now. Look again in about ten minutes." });
    setBusy(false);
    reload();
  }

  return (
    <section className={cardCls} aria-labelledby="unsent-title" data-testid="unsent-emails">
      <h2 id="unsent-title" className={h2Cls}>Emails that haven&apos;t gone out</h2>
      <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
        {o.notifications.map((n) => <li key={n.id}>{emailText(n.kind)}, {n.attempts === 0 ? "not tried yet" : n.attempts === 1 ? "tried once" : "tried " + n.attempts + " times"}</li>)}
      </ul>
      <button type="button" className={`${quietBtn} mt-4`} onClick={retry} disabled={busy}>{busy ? "Sending..." : "Retry notifications"}</button>
      <div aria-live="polite">{result && <div className="mt-3"><FormMessage ok={result.ok}>{result.text}</FormMessage></div>}</div>
    </section>
  );
}

type AdminPart = AdminOrder["subOrders"][number];
/** A late balance on a part that's already refunded. The server refuses to release this hold while the buyer's money is still here. */
const needsRefund = (s: AdminPart, h: AdminPart["holds"][number]) => isRefundOnly(s.status, h.refId) && s.lines.some((l) => l.leftCents > 0);

function Part({ part: s, url, isSuper, paid, reload }: { part: AdminOrder["subOrders"][number]; url: string; isSuper: boolean; paid: boolean; reload: () => void }) {
  const status = partStatusText(s.status);
  return (
    <section className={cardCls} aria-label={"From " + s.seller.displayName} data-testid="admin-order-part">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2Cls}><Link href={"/admin/market/sellers/" + s.sellerId} className="underline-offset-2 hover:underline">{s.seller.displayName}</Link></h2>
        <StatusChip tone={status.tone}>{status.text}</StatusChip>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className={tableCls}>
          <caption className="sr-only">What each item pays, and what {s.seller.displayName} is owed</caption>
          <thead className="bg-slate-50 dark:bg-slate-900">
            <tr>
              <th scope="col" className={thCls}>Item</th>
              {["Price", "Discount", "Our fee", "Fixed fee", "Stripe fee", "Commission", "Seller gets"].map((h) => <th key={h} scope="col" className={`${thCls} text-right`}>{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {s.lines.map((l) => (
              <tr key={l.id}>
                <td className={tdCls}>
                  {l.quantity} x {l.titleSnapshot}
                  {l.commissionBlockedReason && <span className="block text-xs text-slate-500 dark:text-slate-400">No commission: {noCommissionText(l.commissionBlockedReason)}</span>}
                </td>
                <td className={numCls}>{fmtCents(l.grossCents)}</td>
                <td className={numCls}>{fmtCents(l.discountCents)}</td>
                <td className={numCls}>{fmtCents(l.platformFeeCents)}</td>
                <td className={numCls}>{fmtCents(l.fixedFeeShareCents)}</td>
                <td className={numCls}>{l.processingFeeCents === null ? "Pending" : fmtCents(l.processingFeeCents)}</td>
                <td className={numCls}>{fmtCents(l.commissionCents)}</td>
                <td className={numCls}>{fmtCents(l.netCents)}</td>
              </tr>
            ))}
            {!s.booking && <tr>
              <td className={tdCls}>Shipping</td>
              <td className={numCls}>{fmtCents(s.shippingCents)}</td>
              <td className={numCls}>{fmtCents(s.shippingDiscountCents)}</td>
              <td colSpan={4} />
              <td className={numCls}>{fmtCents(s.shippingNetCents)}</td>
            </tr>}
          </tbody>
          <tfoot className="border-t-2 border-slate-200 font-bold dark:border-slate-600">
            <tr>
              <th scope="row" className={`${tdCls} text-left`}>Total</th>
              <td className={numCls}>{fmtCents(s.itemsCents + s.shippingCents)}</td>
              <td className={numCls}>{fmtCents(s.discountCents)}</td>
              <td className={numCls}>{fmtCents(s.platformFeeCents)}</td>
              <td className={numCls}>{fmtCents(s.fixedFeeCents)}</td>
              <td className={numCls}>{s.processingFeeCents === null ? "Pending" : fmtCents(s.processingFeeCents)}</td>
              <td className={numCls}>{fmtCents(s.commissionCents)}</td>
              <td className={numCls} data-testid="seller-net">{fmtCents(s.sellerNetCents)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        These are the amounts from the sale, before any refund. Commission comes out of our fee, so it doesn&apos;t change what the seller gets.{s.taxCents > 0 && " Sales tax on this part is " + fmtCents(s.taxCents) + ", and it isn't the seller's money."}
      </p>
      {s.booking ? <BookingFacts booking={s.booking} /> : <Fulfilment part={s} url={url} reload={reload} />}
      {paid && <SellerMoney part={s} />}
      {s.holds.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Payout holds</h3>
          <ul className="mt-2 space-y-2 text-sm" data-testid="holds">
            {s.holds.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-2">
                <StatusChip tone={h.releasedAt ? "neutral" : "action"}>{h.releasedAt ? "Released" : HOLD_TEXT[h.reason]}</StatusChip>
                <span className="text-slate-600 dark:text-slate-300">{h.note} Since {fmtDateTime(h.placedAt)}{holdRefText(h.refId) && ", " + holdRefText(h.refId)}.</span>
                {isSuper && !h.releasedAt && (needsRefund(s, h) ? <span className={mutedCls} data-testid="refund-only">Refund the balance below to close this.</span> : <ReleaseHold hold={h} onDone={reload} />)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {isSuper && paid && !s.holds.some((h) => h.reason === "MANUAL" && !h.releasedAt) && <div className="mt-4"><PlaceHold subOrderId={s.id} shop={s.seller.displayName} onDone={reload} /></div>}
    </section>
  );
}

/** The address of the visit isn't here: only the buyer and the seller need it. */
function BookingFacts({ booking: b }: { booking: NonNullable<AdminOrder["subOrders"][number]["booking"]> }) {
  const status = bookingStatusText(b);
  return (
    <div className="mt-4" data-testid="admin-booking">
      <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Booking</h3>
      <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <StatusChip tone={status.tone}>{status.text}</StatusChip>
        {bookingDay(b.startAt, b.timezone)} at {bookingTime(b.startAt, b.timezone)}, seller&apos;s time.
      </p>
      <p className={`${mutedCls} mt-1`}>
        The full price is {fmtCents(b.priceCents)}: a {fmtCents(b.depositCents)} deposit and {fmtCents(b.balanceCents)} later. The table above covers what has been paid so far. Nothing is paid out until the booking is finished and the wait after it is over.
      </p>
      {b.balanceDueAt && <p className={`${mutedCls} mt-1`}>{b.status === "AWAITING_BALANCE" ? "The balance is" : "The balance was"} due by {dueText(b.balanceDueAt, b.timezone)}.</p>}
      {b.confirmedByBuyerAt && <p className={`${mutedCls} mt-1`}>The buyer confirmed the work on {bookingDay(b.confirmedByBuyerAt, b.timezone)}.</p>}
      {b.autoReleaseAt && <p className={`${mutedCls} mt-1`}>The seller can be paid from {bookingDay(b.autoReleaseAt, b.timezone)}.</p>}
    </div>
  );
}

function SellerMoney({ part: s }: { part: AdminOrder["subOrders"][number] }) {
  return (
    <div className="mt-4" data-testid="seller-money">
      <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Payouts</h3>
      <p className={`${mutedCls} mt-1`} data-testid="still-owed">
        {s.owedCents > 0 ? "We still owe this seller " + fmtCents(s.owedCents) + " for this order." : s.owedCents < 0 ? "This seller owes us " + fmtCents(-s.owedCents) + " for this order. We take it out of their next payout." : "Nothing is owed either way."}
      </p>
      {s.reserve && (
        <p className={`${mutedCls} mt-1`} data-testid="part-reserve">
          {fmtCents(s.reserve.heldCents)} was put in the seller&apos;s reserve.{s.reserve.consumedCents > 0 && " " + fmtCents(s.reserve.consumedCents) + " of it went to refunds."}
          {s.reserve.status === "HELD" ? " The remaining " + fmtCents(s.reserve.heldCents - s.reserve.consumedCents - s.reserve.releasedCents) + " is due for release on " + fmtDate(s.reserve.releaseAt) + "." : s.reserve.releasedCents > 0 ? " " + fmtCents(s.reserve.releasedCents) + " was released to the seller." : ""}
        </p>
      )}
      {s.transfers.length > 0 && (
        <ul className="mt-2 space-y-2 text-sm" data-testid="transfers">
          {s.transfers.map((t) => {
            const text = TRANSFER_TEXT[t.status];
            return (
              <li key={t.id} className="flex flex-wrap items-center gap-2">
                <StatusChip tone={text.tone}>{text.text}</StatusChip>
                <span className="text-slate-600 dark:text-slate-300">
                  {fmtCents(t.amountCents)}, {fmtDateTime(t.sentAt ?? t.createdAt)}.{t.reversedCents > 0 && " " + fmtCents(t.reversedCents) + " was taken back."}{!t.usesSourceCharge && " Sent from our own Stripe balance."}{t.failure && " " + t.failure}
                  {t.stripeTransferId && <span className="ml-1 break-all font-mono text-xs">{t.stripeTransferId}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Fulfilment({ part: s, url, reload }: { part: AdminOrder["subOrders"][number]; url: string; reload: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function markDelivered(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/delivered", { method: "POST", body: { subOrderId: s.id, reason } });
    if (!r.ok) setError(r.error);
    else setReason("");
    setBusy(false);
    reload();
  }

  if (!["PAID", "ACCEPTED", "SHIPPED", "DELIVERED", "COMPLETED"].includes(s.status)) return null;
  return (
    <div className="mt-4" data-testid="admin-fulfilment">
      <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">Shipping and delivery</h3>
      <ul className={`${mutedCls} mt-2 space-y-1`}>
        <li>{s.acceptedAt ? "Accepted " + fmtDateTime(s.acceptedAt) + "." : "Not accepted yet."}</li>
        <li>{s.shippedAt ? "Shipped " + fmtDateTime(s.shippedAt) + " with " + s.carrier + ", tracking number " + s.trackingNumber + "." : "Not shipped yet."}</li>
        {s.deliveredAt && <li data-testid="admin-delivered">Delivered {fmtDateTime(s.deliveredAt)}. {s.deliveredBy && DELIVERED_BY_TEXT[s.deliveredBy]}</li>}
        {s.payoutEligibleAt && <li>Eligible for payout from {fmtDateTime(s.payoutEligibleAt)}.</li>}
      </ul>
      {s.status === "SHIPPED" && (
        <form onSubmit={markDelivered} className="mt-3 max-w-xl" data-testid="mark-delivered">
          <label htmlFor={"reason-" + s.id} className="block text-sm font-semibold text-slate-700 dark:text-slate-200">Mark as delivered</label>
          <p className={`${mutedCls} mt-1`}>Use this when the buyer can&apos;t or won&apos;t press the button. The seller&apos;s payout wait starts today. Say why, so there&apos;s a record.</p>
          <textarea
            id={"reason-" + s.id}
            className="mt-2 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900"
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={busy}
          />
          <button type="submit" className={`${quietBtn} mt-2`} disabled={busy || reason.trim().length < 5}>{busy ? "Saving..." : "Mark delivered"}</button>
          {error && <div className="mt-2"><FormMessage ok={false}>{error}</FormMessage></div>}
        </form>
      )}
    </div>
  );
}

function Payments({ order: o }: { order: AdminOrder }) {
  return (
    <section className={cardCls} aria-labelledby="payments-title">
      <h2 id="payments-title" className={h2Cls}>Payments</h2>
      <div className="mt-3 overflow-x-auto">
        <table className={tableCls}>
          <caption className="sr-only">Payments for this order</caption>
          <thead className="bg-slate-50 dark:bg-slate-900">
            <tr>
              <th scope="col" className={thCls}>Status</th>
              <th scope="col" className={thCls}>When</th>
              <th scope="col" className={`${thCls} text-right`}>Total</th>
              <th scope="col" className={`${thCls} text-right`}>Tax</th>
              <th scope="col" className={`${thCls} text-right`}>Stripe fee</th>
              <th scope="col" className={thCls}>Stripe charge</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {o.payments.map((p) => {
              const s = paymentText(p);
              return (
                <tr key={p.id}>
                  <td className={tdCls}><StatusChip tone={s.tone}>{s.text}</StatusChip></td>
                  <td className={`${tdCls} whitespace-nowrap`}>{p.paidAt ? fmtDateTime(p.paidAt) : "Checkout end: " + fmtDateTime(p.expiresAt)}</td>
                  <td className={numCls}>{fmtCents(p.totalCents)}</td>
                  <td className={numCls}>{fmtCents(p.taxCents)}</td>
                  <td className={numCls}>{p.processingFeeCents !== null ? fmtCents(p.processingFeeCents) : p.status === "PAID" ? "Pending" : "None"}</td>
                  <td className={`${tdCls} break-all font-mono text-xs`}>{p.stripeChargeId ?? "None"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Ledger({ journals }: { journals: string[] }) {
  return (
    <section className={cardCls} aria-labelledby="ledger-title">
      <h2 id="ledger-title" className={h2Cls}>Ledger</h2>
      {journals.length === 0 ? <p className={`${mutedCls} mt-2`}>Nothing yet. Entries are added when the order is paid.</p> : (
        <ul className="mt-2 space-y-1 text-sm" data-testid="journals">
          {journals.map((j) => (
            <li key={j}>
              <Link href={"/admin/market/ledger?journal=" + encodeURIComponent(j)} className="font-semibold text-navy underline-offset-2 hover:underline dark:text-sky-200">
                {journalText(j)} <span className="break-all font-mono text-xs font-normal text-slate-500 dark:text-slate-400">{j}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type SimAction = "pay" | "pay_fee_pending" | "report_fee" | "dispute" | "inquiry" | "fraud_warning" | "refund";

function Simulate({ order: o, url, reload }: { order: AdminOrder; url: string; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = o.payments[o.payments.length - 1];
  const actions: { key: SimAction; label: string }[] = latest?.status !== "PAID"
    ? [{ key: "pay", label: "Simulate payment" }, { key: "pay_fee_pending", label: "Simulate payment, fee pending" }]
    : [
        ...(latest.processingFeeCents === null ? [{ key: "report_fee" as const, label: "Report the Stripe fee" }] : []),
        { key: "dispute", label: "Simulate a dispute" }, { key: "inquiry", label: "Simulate a question from the bank" }, { key: "fraud_warning", label: "Simulate a fraud warning" }, { key: "refund", label: "Simulate a refund made in Stripe" },
      ];

  async function run(action: SimAction) {
    setBusy(true);
    setError(null);
    const r = await apiRequest(url + "/simulate", { method: "POST", body: { action } });
    if (!r.ok) setError(r.error);
    setBusy(false);
    reload();
  }

  return (
    <section className="rounded-xl border border-dashed border-violet-300 bg-violet-50 p-5 dark:border-violet-700 dark:bg-violet-950" aria-labelledby="simulate-title" data-testid="admin-simulate">
      <h2 id="simulate-title" className="font-bold text-violet-950 dark:text-violet-100">Test tools</h2>
      <p className="mt-1 text-sm text-violet-950 dark:text-violet-100">
        This is a test order, so you can try what Stripe might do. No money moves.{latest && latest.status !== "PAID" && latest.status !== "OPEN" && " This one has ended, so paying now shows what a late payment looks like."}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {actions.map((a, i) => <button key={a.key} type="button" className={i === 0 ? primaryBtn : quietBtn} disabled={busy} onClick={() => run(a.key)}>{a.label}</button>)}
      </div>
      {error && <div className="mt-3"><FormMessage ok={false}>{error}</FormMessage></div>}
    </section>
  );
}

AdminOrderPage.getLayout = (page) => <AdminLayout darkReady>{page}</AdminLayout>;

export const getServerSideProps: GetServerSideProps<MarketAdminBase> = async (ctx) => {
  const r = await loadMarketAdminBase(ctx);
  if ("redirect" in r) return { redirect: r.redirect };
  return { props: r.base };
};

export default AdminOrderPage;
