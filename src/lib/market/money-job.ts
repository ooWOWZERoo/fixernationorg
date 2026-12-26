// The daily money job, and the admin "Run now" on payouts. Vercel cuts a run off after 60 seconds, so each step gets only
// the time that's left. A step that runs out stops between two items, and the next run carries on from there.
import type { AuditBy } from "./audit-row";
import { trySweepBookings } from "./booking-lifecycle";
import { tryAlertOverdueBookings } from "./booking-overdue";
import { getGateway } from "./gateway";
import { runPayoutSweep } from "./payout";
import { reconcileYesterday } from "./reconcile-daily";
import { releaseOverdueHolds } from "./reservations";

/** Below the 60 second limit, so the item a step is on when its time runs out can still finish. */
export const JOB_MS = 52_000;
/** Kept back from the payouts for the ledger check. */
export const CHECK_MS = 5_000;
/** With less time than this the check can't get anywhere. The next run does the day it skipped. */
const MIN_CHECK_MS = 3_000;

type Clock = () => number;

/** What a step may use: its own maximum, or whatever is left after keeping some back. Never less than nothing. */
export const timeLeft = (a: { startedAt: number; now: number; max: number; keep?: number }): number =>
  Math.max(0, Math.min(a.max, a.startedAt + JOB_MS - (a.keep ?? 0) - a.now));

interface JobOptions {
  /** Pays sellers whatever day it is. */
  force?: boolean;
  by?: AuditBy | "system";
  clock?: Clock;
}

async function steps(a: Required<JobOptions>, startedAt: number, keep: number) {
  const left = (max: number) => timeLeft({ startedAt, now: a.clock(), max, keep });
  const held = await releaseOverdueHolds(getGateway, a.by);
  // Before payouts, so a booking that was just closed is counted. None of these looks at the marketplace switch.
  const bookings = await trySweepBookings({ by: a.by, budgetMs: left(10_000) });
  const overdue = await tryAlertOverdueBookings({ budgetMs: left(5_000) });
  const sweep = await runPayoutSweep({ force: a.force, by: a.by, budgetMs: left(40_000) });
  return { held, bookings, overdue, sweep };
}

export async function runMoneyJob({ force = false, by = "system", clock = Date.now }: JobOptions = {}) {
  return steps({ force, by, clock }, clock(), 0);
}

/** The same, then the check of the ledger against Stripe. `check` is null when there was no time for it. */
export async function runDailyMoneyJob({ clock = Date.now }: Pick<JobOptions, "clock"> = {}) {
  const startedAt = clock();
  const done = await steps({ force: false, by: "system", clock }, startedAt, CHECK_MS);
  const budgetMs = timeLeft({ startedAt, now: clock(), max: JOB_MS });
  return { ...done, check: budgetMs < MIN_CHECK_MS ? null : await reconcileYesterday({ budgetMs }) };
}
