// The switch that stops payouts. While it's on, no transfer and no reserve release goes
// out. Refunds and taking money back still work. It has nothing to do with the marketplace
// switch, and it's always read fresh: a cached "not paused" could send money.
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { marketAuditTx, type AuditBy } from "./audit-row";
import { MarketRuleError } from "./errors";
import { PAYOUTS_PAUSED_KEY, isPausedValue } from "./flags-core";
import { requireNote } from "./holds";
import { maskText } from "./scrub";

type Reader = Pick<Prisma.TransactionClient, "setting">;

export const PAUSED_FAILURE = "It wasn't sent, because payouts were paused.";

/** Throws when the database can't say, so nobody takes that for "not paused". */
export async function arePayoutsPaused(client: Reader = db): Promise<boolean> {
  return isPausedValue((await client.setting.findUnique({ where: { key: PAYOUTS_PAUSED_KEY }, select: { value: true } }))?.value);
}

/** The route checks that it's a Super Admin. */
export async function setPayoutsPaused(a: { paused: boolean; reason: string; by: AuditBy }): Promise<void> {
  const reason = requireNote(a.reason);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${PAYOUTS_PAUSED_KEY}))`;
    if ((await arePayoutsPaused(tx)) === a.paused) {
      throw new MarketRuleError("nothing_to_change", a.paused ? "Payouts are already paused. Reload the page." : "Payouts aren't paused. Reload the page.");
    }
    const value = a.paused ? "1" : "0";
    await tx.setting.upsert({ where: { key: PAYOUTS_PAUSED_KEY }, create: { key: PAYOUTS_PAUSED_KEY, value }, update: { value } });
    await marketAuditTx(tx, a.paused ? "market.payout.paused" : "market.payout.resumed", { ...a.by, resource: "MarketFlag", resourceId: PAYOUTS_PAUSED_KEY, metadata: { reason: maskText(reason) } });
  });
}

export interface PauseState {
  since: string | null;
  reason: string | null;
  by: string | null;
}

/** Null when payouts aren't paused. Why comes from the audit log, which is where it's kept. */
export async function loadPause(): Promise<PauseState | null> {
  if (!(await arePayoutsPaused())) return null;
  const entry = await db.auditLog.findFirst({ where: { action: "market.payout.paused", resourceId: PAYOUTS_PAUSED_KEY }, orderBy: { createdAt: "desc" }, select: { createdAt: true, metadata: true, actorEmail: true } });
  const reason = (entry?.metadata as { reason?: unknown } | null)?.reason;
  return { since: entry?.createdAt.toISOString() ?? null, reason: typeof reason === "string" ? reason : null, by: entry?.actorEmail ?? null };
}
