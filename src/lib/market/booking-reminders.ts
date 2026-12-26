// Reminds the buyer and the seller's team that a booking is coming up, and asks the team the morning after how it went. Each
// is said once per booking, which the database makes sure of. It changes no booking and moves no money, so unlike the
// daily booking run it stops while the marketplace or bookings are switched off.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { lockBooking } from "./booking-lifecycle";
import { noticeKind } from "./booking-notice";
import { notifyBooking } from "./booking-notify";
import { isLive, isStillTrue, outcomeDueAt, reminderUntil } from "./booking-reminder-core";
import { errorKind } from "./connect-errors";
import { isBookingEnabled } from "./flags";
import { sendPendingMarketNotifications } from "./order-notify";
import { getMarketRules } from "./rules";

type Reminder = "UPCOMING" | "OUTCOME_NEEDED";
/** The email that's always saved with a reminder. Whoever saves it first is the one who tells everybody. */
const MARK: Record<Reminder, string> = { UPCOMING: noticeKind("UPCOMING", "BUYER"), OUTCOME_NEEDED: noticeKind("OUTCOME_NEEDED", "SELLER") };
const KINDS = [MARK.UPCOMING, noticeKind("UPCOMING", "SELLER"), MARK.OUTCOME_NEEDED];
/** More than one run can handle. Oldest first, so the rest get their turn. */
const LOOK_AT = 500;

export interface ReminderReport {
  /** The marketplace or bookings are switched off, so nothing was looked at. */
  off: boolean;
  /** Bookings whose buyer and seller were reminded. */
  reminded: number;
  /** Bookings whose seller was asked how it went. */
  asked: number;
  /** The next run tries these again. */
  failed: number;
  more: boolean;
}

const untold = (event: Reminder) =>
  ({ status: "CONFIRMED", orderLine: { subOrder: { status: "PAID", order: { paidAt: { not: null }, refunds: { none: { status: "PENDING" } }, notifications: { none: { kind: MARK[event] } } } } } }) satisfies Prisma.BookingWhereInput;

/** False when the booking changed since the list was made, or another run got here first. */
async function tellOnce(bookingId: string, event: Reminder, now: Date): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const b = await lockBooking(tx, bookingId, {});
    const state = { status: b.status, partStatus: b.partStatus, refundRunning: b.order.refunds.length > 0, startAt: b.startAt };
    if (!isLive(state) || !isStillTrue(event, state, now)) return false;
    const { count } = await tx.marketNotification.createMany({ data: [{ kind: MARK[event], ref: bookingId, orderId: b.orderId, subOrderId: b.subOrderId, nextAttemptAt: new Date() }], skipDuplicates: true });
    if (count === 0) return false;
    await notifyBooking(tx, bookingId, event, { team: true });
    return true;
  }, { timeout: 30_000, maxWait: 10_000 });
}

/**
 * A missed run is made up for by the next one: a booking inside the reminder time still gets its reminder until it starts,
 * and a seller who wasn't asked at 9:00 is asked later. Safe to run twice at once.
 */
export async function remindAboutBookings(opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<ReminderReport> {
  const { now = new Date(), limit = 100, budgetMs = 20_000 } = opts;
  const report: ReminderReport = { off: false, reminded: 0, asked: 0, failed: 0, more: false };
  if (!(await isBookingEnabled())) return { ...report, off: true };
  const stopAt = Date.now() + budgetMs;
  const { bookingReminderHours } = await getMarketRules(["bookingReminderHours"]);
  const soon = await db.booking.findMany({
    where: { ...untold("UPCOMING"), startAt: { gt: now, lte: reminderUntil(now, bookingReminderHours) } }, orderBy: [{ startAt: "asc" }, { id: "asc" }], take: LOOK_AT, select: { id: true },
  });
  const over = (await db.booking.findMany({
    where: { ...untold("OUTCOME_NEEDED"), endAt: { lte: now } }, orderBy: [{ endAt: "asc" }, { id: "asc" }], take: LOOK_AT, select: { id: true, endAt: true, timezone: true },
  })).filter((b) => outcomeDueAt(b) <= now);
  // Reminders first: they're no use once the booking has started.
  const due = [...soon.map((b) => ({ id: b.id, event: "UPCOMING" as const })), ...over.map((b) => ({ id: b.id, event: "OUTCOME_NEEDED" as const }))];
  report.more = due.length > limit;
  for (const { id, event } of due.slice(0, limit)) {
    if (Date.now() > stopAt) {
      report.more = true;
      break;
    }
    try {
      if (await tellOnce(id, event, now)) report[event === "UPCOMING" ? "reminded" : "asked"] += 1;
    } catch (err) {
      report.failed += 1;
      console.error("[market] booking reminder not saved:", id, event, errorKind(err));
    }
  }
  // Also the ones an earlier run couldn't send. The daily run would come too late for a reminder.
  await sendPendingMarketNotifications({ kinds: KINDS, limit: limit * 3, stopAt }).catch((err) => console.error("[market] booking reminders not sent yet:", errorKind(err)));
  return report;
}

/** For the hourly job, which does more than this: a problem here never fails it. */
export async function tryRemindAboutBookings(opts: Parameters<typeof remindAboutBookings>[0] = {}): Promise<ReminderReport | null> {
  try {
    return await remindAboutBookings(opts);
  } catch (err) {
    console.error("[market] booking reminders weren't checked:", errorKind(err));
    return null;
  }
}
