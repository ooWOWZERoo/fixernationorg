import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { listDepositAttention, listForModeration } from "@/lib/market/moderation";
import { queueQuerySchema } from "@/lib/market/moderation-input";

// GET: listings by status, oldest first for the review queue, and live services whose deposit can't be charged. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = queueQuerySchema.safeParse(req.query);
  if (!parsed.success) return badInput(res, parsed.error);
  const [list, depositAttention] = await Promise.all([listForModeration(parsed.data), listDepositAttention()]);
  return res.status(200).json({ ...list, depositAttention });
}
