import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import type { GetServerSideProps } from "next";
import { getServerSession } from "next-auth";
import { AccountNav } from "@/components/account/AccountNav";
import { fmtCents, SimulatedBadge, When } from "@/components/admin/market/ui";
import { StatusChip } from "@/components/dashboard/parts";
import { SiteLayout } from "@/components/layout/SiteLayout";
import { SimulatePayment } from "@/components/market/SimulatePayment";
import { sellerCard, sellerPrimaryBtn } from "@/components/market/seller-ui";
import { authOptions } from "@/lib/auth";
import { bookingPath, bookingStatusText } from "@/lib/market/booking-text";
import { loadBuyerBooking, type BookingView } from "@/lib/market/booking-views";
import { finishOnView } from "@/lib/market/order-check";
import { loadSimulatedGateway } from "@/lib/market/simulate-payment";
import { freeCancelText } from "@/lib/market/storefront-core";
import type { NextPageWithLayout } from "@/types/next";

interface Props {
  booking: BookingView;
  /** Back from the payment page just now. Only changes the words: Stripe decides whether it's paid. */
  returned: boolean;
  /** False when Stripe couldn't be asked. */
  checked: boolean;
  canSimulate: boolean;
}

function headline({ booking: b, returned, checked, canSimulate }: Props): { title: string; text: React.ReactNode } {
  if (b.late) return { title: "Your payment came in too late", text: "We'd already given the time up, so you don't have a booking. Our team has been told, and they'll look at your refund." };
  if (b.checking) return { title: "We're checking your booking", text: "We've received your payment and are checking your booking. You don't need to do anything, and please don't pay again." };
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
    case "CANCELED_BY_BUYER":
      return b.paid ? { title: "You canceled this booking", text: "It's no longer on the seller's calendar." } : { title: "This booking wasn't finished", text: "You started again, so we let this one go. You haven't been charged." };
    case "REFUNDED":
      return { title: "Your deposit was refunded", text: "We've sent your money back to the card you paid with. Your bank may take a few days to show it." };
    default:
      return { title: "Your booking", text: "With " + b.seller + "." };
  }
}

const BookingPage: NextPageWithLayout<Props> = (props) => {
  const { booking: b, canSimulate } = props;
  const router = useRouter();
  const status = bookingStatusText(b);
  const { title, text } = headline(props);
  const waiting = b.status === "PENDING_PAYMENT" && !b.checking;
  const live = b.status === "CONFIRMED" || b.status === "AWAITING_BALANCE";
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
        {waiting && !canSimulate && <button type="button" className={sellerPrimaryBtn + " mt-4"} onClick={() => router.replace(router.asPath)}>Check again</button>}
        {canSimulate && <SimulatePayment orderId={b.orderId} page={bookingPath(b.id)} />}
      </div>

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
        <section className={sellerCard} aria-labelledby="visit-title">
          <h2 id="visit-title" className="font-bold text-navy">{b.title}</h2>
          <dl className="mt-3 space-y-3 text-ink">
            <div><dt className="text-sm font-bold text-navy">When</dt><dd data-testid="booking-when">{b.when}</dd></div>
            <div><dt className="text-sm font-bold text-navy">With</dt><dd>{b.seller}</dd></div>
            <div><dt className="text-sm font-bold text-navy">Where</dt><dd>{b.address.map((l) => <span key={l} className="block">{l}</span>)}</dd></div>
            {live && <div><dt className="text-sm font-bold text-navy">Canceling</dt><dd>{freeCancelText(b.cancelFreeHours)}</dd></div>}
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
            {b.balanceCents > 0 && (live || waiting) && <div data-testid="booking-balance"><Row label="Due after the work is done" cents={b.balanceCents} /></div>}
            {b.refundedCents > 0 && <Row label="Refunded" cents={b.refundedCents} />}
          </dl>
        </section>
      </div>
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

// Where Stripe sends the buyer after paying a deposit, and where they come back to later. Works with the marketplace off.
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
  const canSimulate = booking.simulated && booking.status === "PENDING_PAYMENT" && !booking.checking && (await loadSimulatedGateway()) !== null;
  return { props: { booking, returned, checked, canSimulate } };
};

export default BookingPage;
