// When a booking's reminder, and the question to the seller afterwards, are due. Pure: no database.
import type { BookingEvent } from "./booking-notice";
import { addDays, clockTime, localDay } from "./slots-core";

const HOUR = 3_600_000;
const NINE = 9 * 60;

export interface BookingNow {
  status: string;
  /** The booking's part of its order. Refunded in full, it isn't PAID any more. */
  partStatus: string;
  /** Money is moving back, so what happens to the booking isn't known yet. */
  refundRunning: boolean;
  startAt: Date;
}

/** The deposit is paid, nobody has canceled or closed it, and it wasn't refunded. */
export const isLive = (b: BookingNow): boolean => b.status === "CONFIRMED" && b.partStatus === "PAID" && !b.refundRunning;

/** Both of these are only worth saying while they're true, so it's asked again when the email goes out. Every other event has happened. */
export function isStillTrue(event: BookingEvent, b: BookingNow, now: Date): boolean {
  if (event === "UPCOMING") return isLive(b) && b.startAt > now;
  return event !== "OUTCOME_NEEDED" || isLive(b);
}

/** Bookings that start after now and no later than this are due a reminder. Real hours, also when the clocks change. */
export const reminderUntil = (now: Date, hours: number): Date => new Date(now.getTime() + hours * HOUR);

/** 9:00 on the booking's own clock, the day after it ended. One that ends at midnight belongs to the day it was on. */
export const outcomeDueAt = (b: { endAt: Date; timezone: string }): Date =>
  clockTime(b.timezone, addDays(localDay(b.timezone, new Date(b.endAt.getTime() - 1)), 1), NINE);
