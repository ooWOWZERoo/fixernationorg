import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { approveListing, forceUnpublish, reinstateListing, rejectListing, type DecisionResult } from "@/lib/market/moderation";
import { decisionSchema } from "@/lib/market/moderation-input";

// POST: approve, reject, unpublish or reinstate one listing. Any admin. The seller is told afterwards.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (id.length === 0 || id.length > 64) return res.status(404).json({ error: "That listing doesn't exist." });
  const parsed = decisionSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const by = auditBy(req, actor);
  const d = parsed.data;
  try {
    let result: DecisionResult;
    if (d.action === "approve") result = await approveListing(by, actor.id, id);
    else if (d.action === "reject") result = await rejectListing(by, actor.id, id, d.reason);
    else if (d.action === "unpublish") result = await forceUnpublish(by, id, d.reason);
    else result = await reinstateListing(by, id);
    if (!result.ok) {
      return res.status(409).json({ error: "This listing can't go live yet. The seller still has things to finish.", code: "not_ready", problems: result.problems });
    }
    return res.status(200).json({ listing: result.listing });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
