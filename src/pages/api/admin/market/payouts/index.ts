import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { loadPayoutConsole } from "@/lib/market/payout-views";

// GET: what's due, what failed, who owes what, and every payout hold. Any admin. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  return res.status(200).json(await loadPayoutConsole());
}
