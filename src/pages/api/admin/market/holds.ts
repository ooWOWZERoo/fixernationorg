import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { finishReview, placeManualHold, releaseHold } from "@/lib/market/holds";

const id = z.string().min(1).max(64);
const note = z.string().max(2000);
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("place"), subOrderId: id, note }).strict(),
  // `confirmed` is the box about paying the seller in full. A review hold isn't released without it.
  z.object({ action: z.literal("release"), holdId: id, note, confirmed: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("finish_review"), orderId: id, note, confirmed: z.boolean().optional() }).strict(),
]);

// POST: place or release a payout hold, or finish an order's review. Super Admin only (R13). Always says why, and
// the audit entry is written with the change.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  const by = auditBy(req, actor);
  try {
    const { data } = parsed;
    if (data.action === "place") await placeManualHold({ ...data, by });
    else if (data.action === "release") await releaseHold({ ...data, by });
    else await finishReview({ ...data, by });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
