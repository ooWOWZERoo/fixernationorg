import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { listRecentlyClosed, listReportGroups } from "@/lib/market/reports";

// GET: open reports grouped by listing (UNSAFE and IP claims first), and the last 50 closed. Any admin. This is
// the only place a reporter's name and email are read, and they're left out for a shop the admin owns or works for.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const [open, closed] = await Promise.all([listReportGroups(actor.id), listRecentlyClosed()]);
  return res.status(200).json({ ...open, closed });
}
