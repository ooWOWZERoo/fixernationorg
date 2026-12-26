// Bookings whose day has passed while the seller still hasn't said how it went. Until they do, the buyer isn't asked for a
// balance and the seller isn't paid. Admins hear about each one once, and the orders page lists them. It changes no booking and moves no money.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { lockBooking } from "./booking-lifecycle";
import { bookingDay } from "./booking-text";
import { errorKind } from "./connect-errors";
import { addDays } from "./fulfilment-core";
import { notifyAdmins } from "./order-notify";
import { adminOrderPath } from "./order-text";
import { getMarketRules } from "./rules";

/** The saved name of the notice. One per booking, which the database makes sure of. */
export const OVERDUE_NOTICE = "ADMIN_BOOKING_OVERDUE";

const waitingSince = (cutoff: Date) => ({ status: "CONFIRMED", startAt: { lte: cutoff } }) satisfies Prisma.BookingWhereInput;
const cutoffAt = async (now: Date): Promise<Date> => addDays(now, 0 - (await getMarketRules(["bookingOverdueDays"])).bookingOverdueDays);

/** For the admin list. A booking stays on it until it has an outcome, also after the notice. */
export const overdueBookings = async (now: Date) => waitingSince(await cutoffAt(now));

export interface OverdueReport {
  alerted: number;
  more: boolean;
}

async function alertOnce(bookingId: string, cutoff: Date): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { orderId, subOrderId } = await lockBooking(tx, bookingId, {});
    // The seller may have said so since the list was made.
    const b = await tx.booking.findFirst({ where: { id: bookingId, ...waitingSince(cutoff) }, select: { startAt: true, timezone: true, seller: { select: { displayName: true } }, orderLine: { select: { titleSnapshot: true } } } });
    if (!b) return false;
    // It's shown on the site in this same transaction and has no email, so there's nothing left to send.
    const { count } = await tx.marketNotification.createMany({ data: [{ kind: OVERDUE_NOTICE, ref: bookingId, orderId, subOrderId, sentAt: new Date() }], skipDuplicates: true });
    if (count === 0) return false;
    await notifyAdmins(tx, {
      type: "MARKET_BOOKING_OVERDUE", title: "A booking still has no outcome", link: adminOrderPath(orderId),
      body: b.orderLine.titleSnapshot + " with " + b.seller.displayName + " was booked for " + bookingDay(b.startAt, b.timezone) + ". The seller hasn't marked it as done or missed, so it can't move on. Ask them how it went.",
    });
    return true;
  }, { timeout: 30_000, maxWait: 10_000 });
}

export async function alertOverdueBookings(opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<OverdueReport> {
  const { now = new Date(), limit = 50, budgetMs = 5_000 } = opts;
  const stopAt = Date.now() + budgetMs;
  const cutoff = await cutoffAt(now);
  const due = await db.booking.findMany({
    where: { ...waitingSince(cutoff), orderLine: { subOrder: { order: { paidAt: { not: null }, notifications: { none: { kind: OVERDUE_NOTICE } } } } } },
    orderBy: [{ startAt: "asc" }, { id: "asc" }], take: limit + 1, select: { id: true },
  });
  const report: OverdueReport = { alerted: 0, more: due.length > limit };
  for (const { id } of due.slice(0, limit)) {
    if (Date.now() > stopAt) return { ...report, more: true };
    try {
      if (await alertOnce(id, cutoff)) report.alerted += 1;
    } catch (err) {
      console.error("[market] overdue booking not reported:", id, errorKind(err));
    }
  }
  return report;
}

/** For the job that pays sellers afterwards: a problem here never stops that. */
export async function tryAlertOverdueBookings(opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<OverdueReport | null> {
  try {
    return await alertOverdueBookings(opts);
  } catch (err) {
    console.error("[market] overdue bookings weren't checked:", errorKind(err));
    return null;
  }
}
