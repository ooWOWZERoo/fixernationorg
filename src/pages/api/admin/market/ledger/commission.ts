import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { loadCommissionPayable } from "@/lib/market/commission-views";

// GET: what each affiliate is owed in marketplace commission. Any admin. Read-only.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  return res.status(200).json(await loadCommissionPayable());
}
