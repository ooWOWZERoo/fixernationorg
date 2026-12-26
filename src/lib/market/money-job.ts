// The daily money job, and the admin "Run now" on payouts. Vercel cuts a run off after 60 seconds, so each step gets only
// the time that's left. A step that runs out stops between two items, and the next run carries on from there.
import type { AuditBy } from "./audit-row";
import { trySweepBookings } from "./booking-lifecycle";
import { tryAlertOverdueBookings } from "./booking-overdue";
import { getGateway } from "./gateway";
import { runPayoutSweep } from "./payout";
import { trySettleMissingFees } from "./processing-fee";
import { releaseOverdueHolds } from "./reservations";

/** Below the 60 second limit, so the item a step is on when its time runs out can still finish. */
export const JOB_MS = 52_000;

type Clock = () => number;

/** What a step may use: its own maximum, or whatever is left. Never less than nothing. */
export const timeLeft = (a: { startedAt: number; now: number; max: number }): number =>
  Math.max(0, Math.min(a.max, a.startedAt + JOB_MS - a.now));

interface JobOptions {
  /** Pays sellers whatever day it is. */
  force?: boolean;
  by?: AuditBy | "system";
  clock?: Clock;
}

/** The check of the ledger against Stripe has a job of its own (market-reconcile). */
export async function runMoneyJob({ force = false, by = "system", clock = Date.now }: JobOptions = {}) {
  const startedAt = clock();
  const left = (max: number) => timeLeft({ startedAt, now: clock(), max });
  const held = await releaseOverdueHolds(getGateway, by);
  // Before payouts, so a booking that was just closed is counted. None of these looks at the marketplace switch.
  const bookings = await trySweepBookings({ by, budgetMs: left(10_000) });
  const overdue = await tryAlertOverdueBookings({ budgetMs: left(5_000) });
  // Also before payouts, which can't pay an order without it.
  const fees = await trySettleMissingFees(getGateway, { budgetMs: left(8_000) });
  const sweep = await runPayoutSweep({ force, by, budgetMs: left(40_000) });
  return { held, bookings, overdue, fees, sweep };
}
