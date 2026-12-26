import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { loadOverdueQueue } from "@/lib/market/scorecard-sweep";

// GET: paid orders past their handling time with no tracking number. Any admin, read only. Nothing is canceled from here.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketAdmin(req, res))) return;
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  return res.status(200).json(await loadOverdueQueue(page));
}
