import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { clearMarketFlagCache } from "@/lib/market/flags";
import { loadPause, setPayoutsPaused } from "@/lib/market/payout-pause";

const bodySchema = z.object({ paused: z.boolean(), reason: z.string().max(2000) }).strict();

// POST: pause every payout and reserve release, or start them again. Super Admin only, and always with a reason.
// The audit entry is written with the change. Works with the marketplace off.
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
  try {
    await setPayoutsPaused({ ...parsed.data, by: auditBy(req, actor) });
    clearMarketFlagCache();
    return res.status(200).json({ pause: await loadPause() });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
