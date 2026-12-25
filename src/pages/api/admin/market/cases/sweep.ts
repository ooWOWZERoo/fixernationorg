import type { NextApiRequest, NextApiResponse } from "next";
import { auditAs, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { sweepCases } from "@/lib/market/cases";

// POST: send overdue cases to an admin now, the same as the hourly job. Any admin. Moves no money.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  try {
    const report = await sweepCases();
    await auditAs(req, actor, "market.case.sweep_run", "MarketCase", "overdue", { ...report });
    return res.status(200).json(report);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
