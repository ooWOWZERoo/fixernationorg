import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { dismissReports, takeDownReported } from "@/lib/market/reports";
import { reportActionSchema } from "@/lib/market/report-rules";

// POST: act on one listing's open reports. The [id] is the listing's id. "dismiss" closes them (or one, with
// reportId). "unpublish" takes the listing off the shop through the normal admin takedown, then closes them.
// Any admin. Nothing here runs by itself.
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
  const parsed = reportActionSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const by = auditBy(req, actor);
  try {
    const closed =
      parsed.data.action === "dismiss"
        ? await dismissReports(by, actor.id, id, parsed.data.resolution, parsed.data.reportId)
        : await takeDownReported(by, actor.id, id, parsed.data.reason);
    return res.status(200).json({ closed });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
