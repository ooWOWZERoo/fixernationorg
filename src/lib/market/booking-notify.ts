// Tells the buyer and the seller that a booking moved on: a notice on the site and an email each, both saved in the
// caller's transaction. order-notify.ts sends the emails afterwards.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { buildBookingNoticeEmail } from "@/lib/emails/market-booking";
import { siteOrigin } from "@/lib/site-origin";
import { bookingNotice, noticeKind, readNoticeKind, type BookingEvent, type NoticeFacts } from "./booking-notice";
import { isStillTrue } from "./booking-reminder-core";
import { bookingPath, bookingWhen, dueText, sellerBookingPath } from "./booking-text";
import { MarketError } from "./errors";
import { lineTerms } from "./finalize-core";

type Tx = Prisma.TransactionClient;

async function load(client: Pick<Tx, "booking">, where: Prisma.BookingWhereUniqueInput) {
  const b = await client.booking.findUniqueOrThrow({
    where,
    select: {
      id: true, status: true, sellerId: true, buyerId: true, startAt: true, endAt: true, timezone: true, depositCents: true, balanceCents: true, balanceDueAt: true,
      buyer: { select: { email: true } }, seller: { select: { displayName: true, ownerUserId: true, owner: { select: { email: true } } } },
      orderLine: {
        select: {
          id: true, titleSnapshot: true, termsSnapshot: true,
          subOrder: { select: { id: true, status: true, orderId: true, order: { select: { simulated: true, payments: { where: { kind: "BALANCE", status: "PAID" }, select: { totalCents: true } }, refunds: { select: { nonce: true, status: true, amountCents: true } } } } } },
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

const TEAM = ["OWNER", "MANAGER"] as const;
/** What bookingNoticeEmail() gives for an email that would no longer be true, or whose reader has left the seller's team. */
export const NOT_NEEDED = "not_needed";

/** Call it after the booking, and any refund, is saved. Each event is told once. `team` also tells the seller's managers. */
export async function notifyBooking(tx: Tx, bookingId: string, event: BookingEvent, opts: { team?: boolean } = {}): Promise<void> {
  const { b, subOrder, facts } = await load(tx, { id: bookingId });
  for (const side of ["BUYER", "SELLER"] as const) {
    const notice = bookingNotice(event, side, facts);
    if (!notice) continue;
    const main = side === "BUYER" ? b.buyerId : b.seller.ownerUserId;
    const team = side === "SELLER" && opts.team ? await tx.sellerMember.findMany({ where: { sellerId: b.sellerId, role: { in: [...TEAM] }, userId: { not: main } }, select: { userId: true } }) : [];
    const link = side === "BUYER" ? bookingPath(b.id) : sellerBookingPath(b.sellerId, b.id);
    await tx.notification.createMany({ data: [main, ...team.map((m) => m.userId)].map((userId) => ({ userId, link, type: "MARKET_BOOKING_" + event, title: notice.title, body: notice.lines.join(" ") })) });
    // The owner's and the buyer's emails are saved under the booking. A manager's also has their user id.
    const refs = [b.id, ...team.map((m) => b.id + ":" + m.userId)];
    await tx.marketNotification.createMany({ data: refs.map((ref) => ({ kind: noticeKind(event, side), ref, orderId: subOrder.orderId, subOrderId: subOrder.id, nextAttemptAt: new Date() })), skipDuplicates: true });
  }
}

/** Null when it isn't one of these. Written when it's sent, so it goes to the current email address. */
export async function bookingNoticeEmail(n: { kind: string; ref: string }) {
  const read = readNoticeKind(n.kind);
  if (!read) return null;
  const [bookingId, managerId] = n.ref.split(":");
  const { b, subOrder, facts } = await load(db, { id: bookingId });
  if (!isStillTrue(read.event, { status: b.status, partStatus: subOrder.status, refundRunning: subOrder.order.refunds.some((r) => r.status === "PENDING"), startAt: b.startAt }, new Date())) return NOT_NEEDED;
  const manager = managerId ? await db.sellerMember.findFirst({ where: { sellerId: b.sellerId, userId: managerId, role: { in: [...TEAM] } }, select: { user: { select: { email: true } } } }) : null;
  if (managerId && !manager) return NOT_NEEDED;
  const notice = bookingNotice(read.event, read.side, facts);
  if (!notice) throw new MarketError("notification_unknown", "There's no such booking email.");
  const buyer = read.side === "BUYER";
  return {
    to: buyer ? b.buyer.email : (manager?.user.email ?? b.seller.owner.email),
    ...buildBookingNoticeEmail({ simulated: subOrder.order.simulated, orderId: subOrder.orderId, ...notice, buyer, manager: manager !== null, url: siteOrigin() + (buyer ? bookingPath(b.id) : sellerBookingPath(b.sellerId, b.id)) }),
  };
}
