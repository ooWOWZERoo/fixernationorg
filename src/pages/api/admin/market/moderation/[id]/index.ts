import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { getForReview } from "@/lib/market/moderation";
import { REVIEW_CHECKLIST } from "@/lib/market/moderation-rules";

// GET: one listing as the reviewer sees it, with what would stop it going live. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  const view = id.length > 0 && id.length <= 64 ? await getForReview(id) : null;
  if (!view) return res.status(404).json({ error: "That listing doesn't exist." });
  return res.status(200).json({ ...view, checklist: REVIEW_CHECKLIST });
}
