// Tells the buyer and the seller that a booking moved on: a notice on the site and an email each, both saved in the
// caller's transaction. order-notify.ts sends the emails afterwards.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { buildBookingNoticeEmail } from "@/lib/emails/market-booking";
import { siteOrigin } from "@/lib/site-origin";
import { bookingNotice, noticeKind, readNoticeKind, type BookingEvent, type NoticeFacts } from "./booking-notice";
import { bookingPath, bookingWhen, dueText, sellerBookingPath } from "./booking-text";
import { MarketError } from "./errors";
import { lineTerms } from "./finalize-core";

type Tx = Prisma.TransactionClient;

async function load(client: Pick<Tx, "booking">, where: Prisma.BookingWhereUniqueInput) {
  const b = await client.booking.findUniqueOrThrow({
    where,
    select: {
      id: true, sellerId: true, buyerId: true, startAt: true, endAt: true, timezone: true, depositCents: true, balanceCents: true, balanceDueAt: true,
      buyer: { select: { email: true } }, seller: { select: { displayName: true, ownerUserId: true, owner: { select: { email: true } } } },
      orderLine: {
        select: {
          id: true, titleSnapshot: true, termsSnapshot: true,
          subOrder: { select: { id: true, orderId: true, order: { select: { simulated: true, payments: { where: { kind: "BALANCE", status: "PAID" }, select: { totalCents: true } }, refunds: { select: { nonce: true, amountCents: true } } } } } },
        },
      },
    },
  });
  const { subOrder } = b.orderLine;
  const facts: NoticeFacts = {
    title: b.orderLine.titleSnapshot, shop: b.seller.displayName, when: bookingWhen(b), due: b.balanceDueAt && dueText(b.balanceDueAt, b.timezone),
    depositCents: b.depositCents, balanceCents: b.balanceCents, balancePaidCents: subOrder.order.payments.reduce((n, p) => n + p.totalCents, 0),
    refundCents: subOrder.order.refunds.find((r) => r.nonce === "cancel:" + subOrder.id)?.amountCents ?? 0,
    sellerPaysCardFee: lineTerms(b.orderLine).processingPaidBy === "SELLER",
  };
  return { b, subOrder, facts };
}

/** Call it after the booking, and any refund, is saved. Each event is told once. */
export async function notifyBooking(tx: Tx, bookingId: string, event: BookingEvent): Promise<void> {
  const { b, subOrder, facts } = await load(tx, { id: bookingId });
  for (const side of ["BUYER", "SELLER"] as const) {
    const notice = bookingNotice(event, side, facts);
    if (!notice) continue;
    const to = side === "BUYER" ? { userId: b.buyerId, link: bookingPath(b.id) } : { userId: b.seller.ownerUserId, link: sellerBookingPath(b.sellerId, b.id) };
    await tx.notification.create({ data: { ...to, type: "MARKET_BOOKING_" + event, title: notice.title, body: notice.lines.join(" ") } });
    await tx.marketNotification.createMany({ data: [{ kind: noticeKind(event, side), ref: b.id, orderId: subOrder.orderId, subOrderId: subOrder.id, nextAttemptAt: new Date() }], skipDuplicates: true });
  }
}

/** Null when it isn't one of these. Written when it's sent, so it goes to the current email address. */
export async function bookingNoticeEmail(n: { kind: string; ref: string }) {
  const read = readNoticeKind(n.kind);
  if (!read) return null;
  const { b, subOrder, facts } = await load(db, { id: n.ref });
  const notice = bookingNotice(read.event, read.side, facts);
  if (!notice) throw new MarketError("notification_unknown", "There's no such booking email.");
  const buyer = read.side === "BUYER";
  return {
    to: buyer ? b.buyer.email : b.seller.owner.email,
    ...buildBookingNoticeEmail({ simulated: subOrder.order.simulated, orderId: subOrder.orderId, ...notice, buyer, url: siteOrigin() + (buyer ? bookingPath(b.id) : sellerBookingPath(b.sellerId, b.id)) }),
  };
}
