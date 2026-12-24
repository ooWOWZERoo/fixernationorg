import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditAs, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { MarketError, MarketRuleError } from "@/lib/market/errors";
import { reconcileLedger } from "@/lib/market/reconcile";

const when = z.string().datetime({ offset: true, message: "Enter a valid date." }).transform((v) => new Date(v));
const bodySchema = z.object({ from: when, to: when }).strict();

export const config = { maxDuration: 60 };

// POST { from, to }: compares the ledger with Stripe. Super Admin only. Changes nothing except the audit log.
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

  let report;
  try {
    report = await reconcileLedger(parsed.data);
  } catch (err) {
    if (err instanceof MarketError) return res.status(err instanceof MarketRuleError ? err.status : 409).json({ error: err.message, code: err.code });
    console.error("[market/reconcile] failed:", err instanceof Error ? err.name : "unknown");
    return res.status(502).json({ error: "The check couldn't finish, so there's no result. Try again in a minute." });
  }
  await auditAs(req, actor, "market.ledger.reconciled", "MarketLedgerEntry", report.from + "/" + report.to, {
    from: report.from,
    to: report.to,
    matched: report.matched,
    varianceCount: report.variances.length,
    totalVarianceCents: report.totalVarianceCents,
    unbalancedCount: report.unbalanced.length,
    simulatedSkipped: report.simulatedSkipped,
    incomplete: report.incomplete,
  });
  return res.status(200).json({ report });
}
