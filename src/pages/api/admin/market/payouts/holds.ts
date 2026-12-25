import type { NextApiRequest, NextApiResponse } from "next";
import { PayoutHoldReason } from "@prisma/client";
import { z } from "zod";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { badInput } from "@/lib/market/admin-api";
import { loadHeldMoney } from "@/lib/market/payout-views";

const querySchema = z.object({ reason: z.nativeEnum(PayoutHoldReason).optional() });

// GET: open payout holds, by reason, and the reserves with their release dates. Any admin. Works with the marketplace off.
// Placing and releasing a hold is /api/admin/market/holds.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const parsed = querySchema.safeParse(req.query ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  return res.status(200).json(await loadHeldMoney(parsed.data));
}
