import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { BuyerBookingActions } from "@/components/market/BookingActions";
import { BookingThread } from "@/components/market/BookingThread";
import { SimulatePayment } from "@/components/market/SimulatePayment";
import { sellerCard, sellerPrimaryBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { bookingPath, bookingStatusText } from "@/lib/market/booking-text";
import { loadThread, threadAccess, type ThreadMessage } from "@/lib/market/booking-messages";
import { loadBuyerBooking, type BuyerBooking } from "@/lib/market/booking-views";
import { finishOnView } from "@/lib/market/order-check";
import { hasOpenTestBalance, loadSimulatedGateway } from "@/lib/market/simulate-payment";
import { freeCancelText } from "@/lib/market/storefront-core";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  booking: BuyerBooking;
  /** Null until the deposit is paid. */
  messages: ThreadMessage[] | null;
  /** Back from the payment page just now. Only changes the words: Stripe decides whether it's paid. */
  returned: boolean;
  /** False when Stripe couldn't be asked. */
  checked: boolean;
  canSimulate: boolean;
}

function headline({ booking: b, returned, checked, canSimulate }: Props): { title: string; text: React.ReactNode } {
  if (b.late) return { title: "Your payment came in too late", text: "We'd already given the time up, so you don't have a booking. Our team has been told, and they'll look at your refund." };
  if (b.checking) return { title: "We're checking your booking", text: "We've received your payment and are checking your booking. You don't need to do anything, and please don't pay again." };
  if (b.balanceChecking) return { title: "We're checking your payment", text: "We've received a payment for this booking and are checking it. You don't need to do anything, and please don't pay again." };
  switch (b.status) {
    case "PENDING_PAYMENT":
      if (canSimulate) return { title: "Your test booking is ready to pay", text: <>We&apos;re holding the time until <When value={b.holdExpiresAt} time />.</> };
      if (!checked) return { title: "We couldn't check your payment", text: "If you paid, your money is safe with Stripe and this page will catch up. Reload it in a few minutes. Please don't pay again." };
      if (returned) return { title: "Your payment isn't confirmed yet", text: "This usually takes a few seconds. Reload the page in a moment. Please don't pay again if you already have." };
      return { title: "This booking isn't paid", text: <>We&apos;re holding your time until <When value={b.holdExpiresAt} time />. After that it&apos;s open to others, and you can book again from the service&apos;s page.</> };
    case "CONFIRMED":
      return returned ? { title: "You're booked", text: "Your payment went through. We've emailed you a copy." } : { title: "You're booked", text: b.seller + " has your booking." };
    case "EXPIRED":
      return { title: "This booking ended", text: "It wasn't paid in time, so the time is open to others again. You haven't been charged." };
    case "AWAITING_BALANCE": {
      const what = b.seller + " says the work is done. The other " + fmtCents(b.balanceCents) + " is due by " + b.due + ".";
      if (canSimulate) return { title: "Your balance is ready to pay", text: what };
      if (returned) return checked
        ? { title: "Your payment isn't confirmed yet", text: "This usually takes a few seconds. Reload the page in a moment. Please don't pay again if you already have." }
        : { title: "We couldn't check your payment", text: "If you paid, your money is safe with Stripe and this page will catch up. Reload it in a few minutes. Please don't pay again." };
      return b.can.pay ? { title: "Your balance is due", text: what + " If the work isn't finished, message them before you pay." } : { title: "Your balance is due", text: what + " We can't open a payment page right now. If you haven't paid, message them below." };
    }
    case "COMPLETED":
      return b.balancePaid && returned ? { title: "Your balance is paid", text: "Your payment went through. We've emailed you a copy." } : { title: "This booking is done", text: b.confirmed ? "You've paid in full and confirmed the work is done." : "You've paid in full. If something isn't right, message " + b.seller + " below." };
    case "UNPAID_BALANCE":
      return { title: "The time to pay your balance is over", text: "It was due by " + b.due + ", so this booking is closed and " + b.seller + " keeps your deposit." };
    case "NO_SHOW":
      return { title: "This booking was marked as missed", text: b.seller + " says you weren't there, so they keep your deposit. If that's wrong, message them below." };
    case "CANCELED_BY_SELLER":
      return { title: "The seller canceled this booking", text: b.refundedCents > 0 ? "We've sent back everything you paid. Your bank may take a few days to show it." : "We're refunding everything you paid. It can take a few days to show on your card." };
    case "CANCELED_BY_BUYER":
      if (b.paid && b.depositKept) return { title: "You canceled this booking", text: "The free cancellation time had passed, so " + b.seller + " keeps your deposit." };
      return b.paid ? { title: "You canceled this booking", text: b.refundedCents > 0 ? "We've sent your deposit back to the card you paid with. Your bank may take a few days to show it." : "We're refunding your deposit. It can take a few days to show on your card." } : { title: "This booking wasn't finished", text: "You started again, so we let this one go. You haven't been charged." };
    case "REFUNDED":
      return { title: b.balancePaid ? "Your payments were refunded" : "Your deposit was refunded", text: "We've sent your money back to the card you paid with. Your bank may take a few days to show it." };
    default:
      return { title: "Your booking", text: "With " + b.seller + "." };
  }
}

const BookingPage: NextPageWithLayout<Props> = (props) => {
  const { booking: b, canSimulate, messages } = props;
  const router = useRouter();
  const status = bookingStatusText(b);
  const { title, text } = headline(props);
  const waiting = b.status === "PENDING_PAYMENT" && !b.checking;
  const live = b.status === "CONFIRMED" || b.status === "AWAITING_BALANCE";
  const confirming = b.status === "AWAITING_BALANCE" && props.returned && !canSimulate;
  return (
    <section className="px-4 py-10 sm:px-6 lg:px-8 xl:px-10">
      <Head>
        <title>Your booking | Fixer Market</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <AccountNav />
      <p className="mt-6 text-sm"><Link href="/account/bookings" className="font-semibold text-navy underline underline-offset-2">All bookings</Link></p>

      <div className={sellerCard + " mt-4"} data-testid="booking-summary">
        <p className="flex flex-wrap items-center gap-2">
          <StatusChip tone={status.tone}>{status.text}</StatusChip>
          {b.simulated && <SimulatedBadge />}
        </p>
        <h1 className="mt-2 font-display text-3xl font-normal text-navy">{title}</h1>
        <p className="mt-2 text-ink">{text}</p>
        <p className="mt-2 break-all text-sm text-ink-soft">Order {b.orderId}, placed <When value={b.bookedAt} /></p>
        {((waiting && !canSimulate) || confirming) && <button type="button" className={sellerPrimaryBtn + " mt-4"} onClick={() => router.replace(router.asPath)}>Check again</button>}
        {!canSimulate && !confirming && <BuyerBookingActions booking={b} />}
        {canSimulate && <SimulatePayment orderId={b.orderId} page={bookingPath(b.id)} />}
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <section className={sellerCard} aria-labelledby="visit-title">
          <h2 id="visit-title" className="font-bold text-navy">{b.title}</h2>
          <dl className="mt-3 space-y-3 text-ink">
            <div><dt className="text-sm font-bold text-navy">When</dt><dd data-testid="booking-when">{b.when}</dd></div>
            <div><dt className="text-sm font-bold text-navy">With</dt><dd>{b.seller}</dd></div>
            <div><dt className="text-sm font-bold text-navy">Where</dt><dd>{b.address.map((l) => <span key={l} className="block">{l}</span>)}</dd></div>
            {b.status === "CONFIRMED" && <div><dt className="text-sm font-bold text-navy">Canceling</dt><dd>{freeCancelText(b.cancelFreeHours)}</dd></div>}
          </dl>
        </section>

        <section className={sellerCard} aria-labelledby="money-title">
          <h2 id="money-title" className="font-bold text-navy">What it costs</h2>
          <dl className="mt-2 text-ink">
            <Row label="Price" cents={b.priceCents} />
            {b.paid && b.taxCents > 0 && <Row label="Sales tax paid" cents={b.taxCents} />}
            <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-navy/10 pt-3 text-navy">
              <dt className="font-bold">{b.balanceCents === 0 ? (b.paid ? "Paid in full" : "To pay") : b.paid ? "Deposit paid" : "Deposit"}</dt>
              <dd className="font-display text-3xl tabular-nums" data-testid="booking-deposit">{fmtCents(b.depositCents)}</dd>
            </div>
            {b.balanceCents > 0 && (live || waiting) && <div data-testid="booking-balance"><Row label={b.status === "AWAITING_BALANCE" ? "Balance due" : "Due after the work is done"} cents={b.balanceCents} /></div>}
            {b.balancePaid && <Row label="Balance paid" cents={b.balanceCents} />}
            {b.refundedCents > 0 && <Row label="Refunded" cents={b.refundedCents} />}
          </dl>
        </section>
      </div>
      {messages && <div className="mt-6"><BookingThread bookingId={b.id} initial={{ messages, canSend: true }} other={b.seller} /></div>}
    </section>
  );
};

function Row({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="flex justify-between gap-4 py-1.5">
      <dt>{label}</dt>
      <dd className="tabular-nums">{fmtCents(cents)}</dd>
    </div>
  );
}

BookingPage.getLayout = (page) => <SiteLayout>{page}</SiteLayout>;

// Where Stripe sends the buyer after paying a deposit or a balance, and where they come back to later. Works with the marketplace off.
// Nothing in the address is believed: the booking must be theirs, and Stripe is asked about the payment.
export const getServerSideProps: GetServerSideProps<Props> = async (ctx) => {
  ctx.res.setHeader("Cache-Control", "private, no-store");
  ctx.res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const id = typeof ctx.params?.id === "string" ? ctx.params.id.slice(0, 100) : "";
  const session = await getServerSession(ctx.req, ctx.res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return { redirect: { destination: "/signin?callbackUrl=" + encodeURIComponent(ctx.resolvedUrl), permanent: false } };
  // Before Stripe is asked anything, so nobody can set off work on somebody else's booking.
  const before = await loadBuyerBooking(id, userId);
  if (!before) return { notFound: true };
  const returned = ctx.query.checkout === "success";
  const checked = await finishOnView(before.orderId, returned);
  const booking = await loadBuyerBooking(id, userId);
  if (!booking) return { notFound: true };
  const waiting = booking.status === "PENDING_PAYMENT" ? !booking.checking : booking.status === "AWAITING_BALANCE" && !booking.balanceChecking && booking.simulated && (await hasOpenTestBalance(booking.orderId));
  const canSimulate = booking.simulated && waiting && (await loadSimulatedGateway()) !== null;
  const access = await threadAccess(id, userId);
  return { props: { booking, returned, checked, canSimulate, messages: access && (await loadThread(access)) } };
};

export default BookingPage;
