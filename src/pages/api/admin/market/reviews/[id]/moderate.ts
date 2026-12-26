import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { parseModeration } from "@/lib/market/review-core";
import { moderate } from "@/lib/market/reviews";

// POST: an admin's decision on a review, a reply or a shop's report. Approving and dismissing take no reason. Turning something
// down or taking it down needs one of six fixed reasons, and none of them is about the rating. Any admin, except for their own shop.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (id.length === 0 || id.length > 64) return res.status(404).json({ error: "That item isn't in the queue." });
  const parsed = parseModeration(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.message, code: "moderation_invalid" });
  try {
    return res.status(200).json(await moderate(auditBy(req, actor), actor.id, id, parsed.value));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
