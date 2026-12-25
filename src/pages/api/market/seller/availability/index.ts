import type { NextApiRequest, NextApiResponse } from "next";
import { loadAvailability } from "@/lib/market/availability";
import { sellerRequest } from "@/lib/market/seller-api";

// GET: this seller's weekly hours, and changed days from today on.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  return res.status(200).json({ timezone: who.ctx.seller.timezone, ...(await loadAvailability(who.ctx.seller)) });
}
