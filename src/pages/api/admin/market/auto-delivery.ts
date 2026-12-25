import type { NextApiRequest, NextApiResponse } from "next";
import { runAutoDelivery } from "@/lib/market/auto-delivery";
import { auditAs, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";

// POST: deliver shipped orders that have waited long enough. Any admin. Works with the marketplace off and
// never talks to Stripe. Always audited, and each order it delivers is audited too.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  try {
    const report = await runAutoDelivery({ limit: 50 });
    await auditAs(req, actor, "market.auto_delivery.run", "MarketSubOrder", "shipped", { ...report });
    return res.status(200).json(report);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
