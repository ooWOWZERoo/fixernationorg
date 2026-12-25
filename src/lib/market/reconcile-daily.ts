// The daily check of the ledger against Stripe: yesterday, then any earlier day that was never
// fully checked. It only reports: an admin hears about differences and about a check that
// couldn't finish, and nothing is ever put right by itself. It never throws, because it
// runs after the payout job and must not make that look like it failed.
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind } from "./connect-errors";
import { getGateway, type StripeGateway } from "./gateway";
import { lockJournal } from "./ledger-core";
import { notifyAdmins } from "./order-notify";
import { MAX_RECONCILE_DAYS, problemCount, reconcileAudit, reconcileLedger, type LedgerReconciliation } from "./reconcile";
import { formatCents } from "./terms-form";

const DAY_MS = 86_400_000;
const ACTION = "market.ledger.reconciled";
/** With less time than this left, an earlier day waits for the next run. */
const MIN_CATCH_UP_MS = 2_000;

export interface DailyCheck {
  state: "nothing_to_check" | "matched" | "differences" | "incomplete";
  problems: number;
}

interface Day {
  from: Date;
  to: Date;
  day: string;
}

/** A UTC day, counted back from this one. */
function dayBack(now: Date, back: number): Day {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back));
  return { from, to: new Date(from.getTime() + DAY_MS), day: from.toISOString().slice(0, 10) };
}
export const yesterdayOf = (now: Date): Day => dayBack(now, 1);
const resourceIdOf = (d: Day) => d.from.toISOString() + "/" + d.to.toISOString();

type RunRecord = { failed?: boolean; incomplete?: boolean; automatic?: boolean; alerted?: boolean; alertedIncomplete?: boolean; from?: string; to?: string; varianceCount?: number; unbalancedCount?: number; unconfirmedCount?: number };
const recordOf = (row: { metadata: unknown }): RunRecord => (row.metadata ?? {}) as RunRecord;
const isComplete = (m: RunRecord) => !m.failed && m.incomplete === false;
const problemsIn = (m: RunRecord) => (m.varianceCount ?? 0) + (m.unbalancedCount ?? 0) + (m.unconfirmedCount ?? 0);

/**
 * The days before today that no run has fully checked, oldest first. It goes back 31 days, or to
 * the first real payment. A run an admin started counts too, for the days that were over by then.
 */
async function uncheckedDays(now: Date): Promise<(Day & { tried: boolean })[]> {
  const first = await db.marketPayment.findFirst({ where: { simulated: false }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
  if (!first) return [];
  const days = Array.from({ length: MAX_RECONCILE_DAYS }, (_, i) => dayBack(now, MAX_RECONCILE_DAYS - i)).filter((d) => d.to > first.createdAt);
  if (days.length === 0) return [];
  const runs = await db.auditLog.findMany({
    where: { action: ACTION, OR: [{ resourceId: { in: days.map(resourceIdOf) } }, { createdAt: { gte: days[0].to } }] },
    select: { resourceId: true, createdAt: true, metadata: true },
  });
  return days.flatMap((d) => {
    const own = runs.filter((r) => r.resourceId === resourceIdOf(d));
    const covered = runs.some((r) => {
      const m = recordOf(r);
      if (!isComplete(m)) return false;
      if (m.automatic) return r.resourceId === resourceIdOf(d);
      return r.createdAt >= d.to && !!m.from && !!m.to && new Date(m.from) <= d.from && new Date(m.to) >= d.to;
    });
    return covered ? [] : [{ ...d, tried: own.length > 0 }];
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
  const { now = new Date(), budgetMs = 15_000, loadGateway = getGateway } = opts;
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
}

async function checkDay(d: Day, budgetMs: number, loadGateway: () => Promise<StripeGateway>): Promise<DayCheck> {
  let report: LedgerReconciliation | null = null;
  let failure: string | null = null;
  try {
    const run = async () => reconcileLedger({ from: d.from, to: d.to, stopAt: Date.now() + budgetMs * 0.8 }, await loadGateway());
    report = await within(run(), budgetMs);
  } catch (err) {
    failure = errorKind(err);
    console.error("[market] daily ledger check didn't finish:", d.day, failure);
  }
  const problems = report ? problemCount(report) : 0;
  const incomplete = !report || report.incomplete;
  const resourceId = resourceIdOf(d);
  await db.$transaction(async (tx) => {
    // The job can run twice, even at the same time. The second one has to see what the first one told.
    await lockJournal(tx, "check:" + resourceId);
    const before = (await tx.auditLog.findMany({ where: { action: ACTION, resourceId }, select: { metadata: true } })).map(recordOf);
    // Again only when there are more problems than the last time somebody was told.
    const alerted = problems > Math.max(0, ...before.filter((m) => m.alerted).map(problemsIn));
    const alertedIncomplete = incomplete && !before.some((m) => m.alertedIncomplete || isComplete(m));
    const result = report ? reconcileAudit(report) : { from: d.from.toISOString(), to: d.to.toISOString(), incomplete: true, failed: true, failure };
    await marketAuditTx(tx, ACTION, { actor: "system", resource: "MarketLedgerEntry", resourceId, metadata: { ...result, automatic: true, alerted, alertedIncomplete } });
    if (!alerted && !alertedIncomplete) return;
    await notifyAdmins(tx, {
      type: "MARKET_LEDGER_CHECK",
      title: alerted ? "The marketplace ledger doesn't match Stripe" : "The marketplace ledger check didn't finish",
      body: alerted ? alertText(report!, d.day) : unfinishedText(d.day),
      link: "/admin/market/ledger?tab=reconcile&from=" + d.day + "&to=" + d.day,
    });
  });
  return { problems, incomplete, failed: !report };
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
