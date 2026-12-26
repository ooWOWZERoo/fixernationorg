import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { loadAdminCard, loadAdminCards } from "@/lib/market/scorecard";

// GET: every seller's newest scorecard, or one seller's with ?sellerId=. Any admin, read only. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketAdmin(req, res))) return;
  const sellerId = req.query.sellerId;
  if (Array.isArray(sellerId)) return res.status(400).json({ error: "Choose one seller." });
  if (sellerId) {
    const card = await loadAdminCard(sellerId);
    return card ? res.status(200).json(card) : res.status(404).json({ error: "That seller doesn't exist." });
  }
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  return res.status(200).json(await loadAdminCards(page));
}
