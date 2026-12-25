// The daily check of yesterday's ledger against Stripe. It only reports: an admin hears
// about differences, and nothing is ever put right by itself. It never throws, because it
// runs after the payout job and must not make that look like it failed.
import { db } from "@/lib/db";
import { marketAuditTx } from "./audit-row";
import { errorKind } from "./connect-errors";
import { getGateway, type StripeGateway } from "./gateway";
import { notifyAdmins } from "./order-notify";
import { problemCount, reconcileAudit, reconcileLedger, type LedgerReconciliation } from "./reconcile";
import { formatCents } from "./terms-form";

const DAY_MS = 86_400_000;

export interface DailyCheck {
  state: "nothing_to_check" | "matched" | "differences" | "incomplete";
  problems: number;
}

/** The UTC day before this one. */
export function yesterdayOf(now: Date): { from: Date; to: Date; day: string } {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to.getTime() - DAY_MS);
  return { from, to, day: from.toISOString().slice(0, 10) };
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

export async function reconcileYesterday(opts: { now?: Date; budgetMs?: number; loadGateway?: () => Promise<StripeGateway> } = {}): Promise<DailyCheck> {
  const { now = new Date(), budgetMs = 15_000, loadGateway = getGateway } = opts;
  const { from, to, day } = yesterdayOf(now);
  const resourceId = from.toISOString() + "/" + to.toISOString();
  try {
    // Without a single real payment there's nothing of ours in Stripe, and a site that isn't set up for it stays quiet.
    if (!(await db.marketPayment.findFirst({ where: { simulated: false }, select: { id: true } }))) return { state: "nothing_to_check", problems: 0 };
    let report: LedgerReconciliation;
    try {
      const run = async () => reconcileLedger({ from, to, stopAt: Date.now() + budgetMs * 0.8 }, await loadGateway());
      report = await within(run(), budgetMs);
    } catch (err) {
      console.error("[market] daily ledger check didn't finish:", errorKind(err));
      const metadata = { from: from.toISOString(), to: to.toISOString(), automatic: true, incomplete: true, failed: true, failure: errorKind(err) };
      await db.$transaction((tx) => marketAuditTx(tx, "market.ledger.reconciled", { actor: "system", resource: "MarketLedgerEntry", resourceId, metadata }));
      return { state: "incomplete", problems: 0 };
    }
    const problems = problemCount(report);
    await db.$transaction(async (tx) => {
      // The job can run twice in a day. One message is enough.
      const told = problems > 0 && (await tx.auditLog.findFirst({ where: { action: "market.ledger.reconciled", resourceId, metadata: { path: ["alerted"], equals: true } }, select: { id: true } }));
      const alerted = problems > 0 && !told;
      await marketAuditTx(tx, "market.ledger.reconciled", { actor: "system", resource: "MarketLedgerEntry", resourceId, metadata: { ...reconcileAudit(report), automatic: true, alerted } });
      if (alerted) await notifyAdmins(tx, { type: "MARKET_LEDGER_CHECK", title: "The marketplace ledger doesn't match Stripe", body: alertText(report, day), link: "/admin/market/ledger?tab=reconcile&from=" + day + "&to=" + day });
    });
    return { state: problems > 0 ? "differences" : report.incomplete ? "incomplete" : "matched", problems };
  } catch (err) {
    console.error("[market] daily ledger check not saved:", errorKind(err));
    return { state: "incomplete", problems: 0 };
  }
}

function alertText(r: LedgerReconciliation, day: string): string {
  const n = problemCount(r);
  return (
    "The daily check for " + day + " (UTC) found " + n + (n === 1 ? " problem" : " problems") +
    (r.totalVarianceCents > 0 ? ", with " + formatCents(r.totalVarianceCents) + " in differences" : "") +
    ". Nothing was changed. Open the ledger to see what they are."
  );
}
