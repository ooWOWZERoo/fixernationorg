import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { runScorecards } from "@/lib/market/scorecard";

// POST: "Run now" for the nightly scorecard job. Any admin: it only works the numbers out again from the orders, cases and
// disputes, and replaces the saved cards. It changes no seller, order or money. It does nothing until the scorecard values are set.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  try {
    return res.status(200).json(await runScorecards({ by: auditBy(req, actor) }));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
