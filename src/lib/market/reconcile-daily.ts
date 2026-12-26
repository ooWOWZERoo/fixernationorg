// The daily check of the ledger against Stripe: yesterday, then any earlier day that was never
// fully checked. It only reports: an admin hears about differences and about a check that
// couldn't finish, and nothing is ever put right by itself. It never throws. Every try is
// saved in MarketReconcileRun, which is also where it reads what's still open.
import { db } from "@/lib/db";
import type { AuditBy } from "./audit-row";
import { errorKind } from "./connect-errors";
import { MarketRuleError } from "./errors";
import { getGateway, type StripeGateway } from "./gateway";
import { lockJournal } from "./ledger-core";
import { notifyAdmins } from "./order-notify";
import { MAX_RECONCILE_DAYS, problemCount, reconcileLedger, type LedgerReconciliation } from "./reconcile";
import { dayBack, environmentNow, parseDay, saveRun, yesterdayOf, type Day } from "./reconcile-runs";
import { formatCents } from "./terms-form";

/** With less time than this left, an earlier day waits for the next run. */
const MIN_CATCH_UP_MS = 2_000;
/** The job and "Run for a day" both stop after 60 seconds. This leaves time to save and answer. */
export const CHECK_BUDGET_MS = 45_000;

export interface DailyCheck {
  state: "nothing_to_check" | "matched" | "differences" | "incomplete";
  problems: number;
}

type RunState = { failed: boolean; incomplete: boolean; stripeSimulated: boolean };
const isComplete = (r: RunState) => !r.failed && !r.incomplete && !r.stripeSimulated;

/**
 * The days before today that aren't fully checked, oldest first. It goes back 31 days, or to the
 * first real payment. A day's own latest try decides. A longer range an admin compared counts too,
 * when the day was over by then and nothing went wrong with the day after it.
 */
async function uncheckedDays(now: Date): Promise<(Day & { tried: boolean })[]> {
  const first = await db.marketPayment.findFirst({ where: { simulated: false }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  if (!first) return [];
  const days = Array.from({ length: MAX_RECONCILE_DAYS }, (_, i) => dayBack(now, MAX_RECONCILE_DAYS - i)).filter((d) => d.to > first.createdAt);
  if (days.length === 0) return [];
  const runs = await db.marketReconcileRun.findMany({
    where: { environment: environmentNow(), OR: [{ day: { in: days.map((d) => d.day) } }, { day: null, ranAt: { gte: days[0].to } }] },
    orderBy: { seq: "asc" },
    select: { seq: true, day: true, from: true, to: true, ranAt: true, failed: true, incomplete: true, stripeSimulated: true },
  });
  return days.flatMap((d) => {
    const own = runs.filter((r) => r.day === d.day).at(-1);
    const covered = (own !== undefined && isComplete(own)) || runs.some((r) => r.day === null && isComplete(r) && r.ranAt >= d.to && r.from <= d.from && r.to >= d.to && r.seq > (own?.seq ?? 0));
    return covered ? [] : [{ ...d, tried: own !== undefined }];
  });
}

/** For the ledger page: the days still open. Yesterday only counts once a run has tried it. */
export async function openCheckDays(now: Date = new Date()): Promise<string[]> {
  const yesterday = yesterdayOf(now).day;
  return (await uncheckedDays(now)).filter((d) => d.tried || d.day !== yesterday).map((d) => d.day);
}

/** Gives up waiting. The reading that's still going on changes nothing, so it can be left. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("took too long"), { name: "TookTooLong" })), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Yesterday goes first and can use all the time there is. Earlier days get what's left, and never
 * more than half of it each, so one that always runs out of time can't hold up the others.
 */
export async function reconcileYesterday(opts: { now?: Date; budgetMs?: number; loadGateway?: () => Promise<StripeGateway> } = {}): Promise<DailyCheck> {
  const { now = new Date(), budgetMs = CHECK_BUDGET_MS, loadGateway = getGateway } = opts;
  const deadline = Date.now() + budgetMs;
  try {
    // Without a single real payment there's nothing of ours in Stripe, and a site that isn't set up for it stays quiet.
    if (!(await db.marketPayment.findFirst({ where: { simulated: false }, select: { id: true } }))) return { state: "nothing_to_check", problems: 0 };
    const yesterday = yesterdayOf(now);
    const first = await checkDay(yesterday, budgetMs, loadGateway);
    const checks = [first];
    // When Stripe can't be reached there's no point in asking about other days.
    if (!first.failed) {
      for (const d of await uncheckedDays(now)) {
        if (d.day === yesterday.day) continue;
        const left = deadline - Date.now();
        if (left < MIN_CATCH_UP_MS) break;
        checks.push(await checkDay(d, left / 2, loadGateway));
      }
    }
    const problems = checks.reduce((n, c) => n + c.problems, 0);
    return { state: problems > 0 ? "differences" : checks.some((c) => c.incomplete) ? "incomplete" : "matched", problems };
  } catch (err) {
    console.error("[market] daily ledger check not saved:", errorKind(err));
    return { state: "incomplete", problems: 0 };
  }
}

interface DayCheck {
  problems: number;
  incomplete: boolean;
  failed: boolean;
  runId: string;
  report: LedgerReconciliation | null;
}

/** Checks one day and saves the try. Only the daily run tells the admins: whoever starts one by hand sees the result. */
async function checkDay(d: Day, budgetMs: number, loadGateway: () => Promise<StripeGateway>, by: AuditBy | "system" = "system"): Promise<DayCheck> {
  let report: LedgerReconciliation | null = null;
  let stripeSimulated = false;
  let failure: string | null = null;
  try {
    const run = async () => {
      const gateway = await loadGateway();
      stripeSimulated = gateway.kind === "simulated";
      return reconcileLedger({ from: d.from, to: d.to, stopAt: Date.now() + budgetMs * 0.8 }, gateway);
    };
    report = await within(run(), budgetMs);
  } catch (err) {
    failure = errorKind(err);
    console.error("[market] daily ledger check didn't finish:", d.day, failure);
  }
  const problems = report ? problemCount(report) : 0;
  const incomplete = !report || report.incomplete;
  const automatic = by === "system";
  const runId = await db.$transaction(async (tx) => {
    // The job can run twice, even at the same time. The second one has to see what the first one told.
    await lockJournal(tx, "check:" + d.day);
    const before = await tx.marketReconcileRun.findMany({ where: { environment: environmentNow(), day: d.day } });
    // Again only when there are more problems than the last time somebody was told.
    const alerted = automatic && problems > Math.max(0, ...before.filter((r) => r.alerted).map((r) => r.varianceCount + r.unbalancedCount + r.unconfirmedCount));
    const alertedIncomplete = automatic && incomplete && !before.some((r) => r.alertedIncomplete || isComplete(r));
    const { id } = await saveRun(tx, { from: d.from, to: d.to, day: d.day, report, failure, stripeSimulated, automatic, alerted, alertedIncomplete, by });
    if (!alerted && !alertedIncomplete) return id;
    await notifyAdmins(tx, {
      type: "MARKET_LEDGER_CHECK",
      title: alerted ? "The marketplace ledger doesn't match Stripe" : "The marketplace ledger check didn't finish",
      body: alerted ? alertText(report!, d.day) : unfinishedText(d.day),
      link: "/admin/market/ledger?tab=reconcile&from=" + d.day + "&to=" + d.day,
    });
    return id;
  });
  return { problems, incomplete, failed: !report, runId, report };
}

/** "Run for a day": the same check, started by a Super Admin. A try that fails is saved as failed. */
export async function reconcileDay(a: { day: string; by: AuditBy; now?: Date; budgetMs?: number; loadGateway?: () => Promise<StripeGateway> }): Promise<{ runId: string; failed: boolean; report: LedgerReconciliation | null }> {
  const { now = new Date(), budgetMs = CHECK_BUDGET_MS, loadGateway = getGateway } = a;
  const d = parseDay(a.day);
  if (!d) throw new MarketRuleError("day_invalid", "Enter a valid date.", 400);
  if (d.to > now) throw new MarketRuleError("day_not_over", "That day isn't over yet. Days end at midnight UTC.", 400);
  const { runId, failed, report } = await checkDay(d, budgetMs, loadGateway, a.by);
  return { runId, failed, report };
}

const unfinishedText = (day: string): string =>
  "The daily check for " + day + " (UTC) couldn't compare everything with Stripe, so there may be differences we haven't seen. It tries again every day for a month, or a Super Admin can run it from the ledger page.";

function alertText(r: LedgerReconciliation, day: string): string {
  const n = problemCount(r);
  return (
    "The daily check for " + day + " (UTC) found " + n + (n === 1 ? " problem" : " problems") +
    (r.totalVarianceCents > 0 ? ", with " + formatCents(r.totalVarianceCents) + " in differences" : "") +
    ". " + (r.incomplete ? "It couldn't check everything, so there may be more. " : "") + "Nothing was changed. Open the ledger to see what they are."
  );
}
