import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { errorKind } from "@/lib/market/connect-errors";
import { MarketError, MarketRuleError } from "@/lib/market/errors";
import { getGateway } from "@/lib/market/gateway";
import { reconcileLedger, type LedgerReconciliation } from "@/lib/market/reconcile";
import { saveRun, wholeDay } from "@/lib/market/reconcile-runs";

const when = z.string().datetime({ offset: true, message: "Enter a valid date." }).transform((v) => new Date(v));
const bodySchema = z.object({ from: when, to: when }).strict();

export const config = { maxDuration: 60 };
/** Leaves time to answer with what was checked by then. */
const BUDGET_MS = 40_000;

// POST { from, to }: compares the ledger with Stripe. Super Admin only. Changes nothing, and saves the try, also when it fails.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const { from, to } = parsed.data;

  const startedAt = new Date();
  let stripeSimulated = false;
  const save = (report: LedgerReconciliation | null, failure: string | null) =>
    db.$transaction((tx) => saveRun(tx, { startedAt, from, to, day: wholeDay(from, to, startedAt), report, failure, stripeSimulated, automatic: false, by: auditBy(req, actor) }));

  let report: LedgerReconciliation;
  try {
    const gateway = await getGateway();
    stripeSimulated = gateway.kind === "simulated";
    report = await reconcileLedger({ from, to, stopAt: Date.now() + BUDGET_MS }, gateway);
  } catch (err) {
    // A range nobody can compare isn't a try.
    if (err instanceof MarketRuleError && err.code === "reconcile_range") return res.status(err.status).json({ error: err.message, code: err.code });
    await save(null, errorKind(err));
    if (err instanceof MarketError) return res.status(err instanceof MarketRuleError ? err.status : 409).json({ error: err.message, code: err.code });
    console.error("[market/reconcile] failed:", errorKind(err));
    return res.status(502).json({ error: "The check couldn't finish, so there's no result. Try again in a minute." });
  }
  await save(report, null);
  return res.status(200).json({ report });
}
