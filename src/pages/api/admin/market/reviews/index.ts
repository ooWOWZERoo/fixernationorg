import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { loadAdminQueue } from "@/lib/market/reviews";

// GET: what is waiting for a check, oldest first, and how often each star rating has been turned down. Any admin.
// There are no filters and no sort options: the queue never looks at the rating, and the items don't carry one.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  return res.status(200).json(await loadAdminQueue(actor.id));
}
