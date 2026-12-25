import type { NextApiRequest, NextApiResponse } from "next";
import { auditAs, auditBy, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { runCredentialSweep } from "@/lib/market/credentials";

const RESOURCE = "MarketSellerCredential";

// POST: "Run now" for the daily credential job. Any admin, like the delivery run: it moves no money. It marks
// credentials past their day as expired and sends the 30 and 7 day reminders. It never hides a listing.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  try {
    const report = await runCredentialSweep({ by: auditBy(req, actor) });
    await auditAs(req, actor, "market.credential.sweep_run", RESOURCE, "all", { ...report });
    return res.status(200).json(report);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
