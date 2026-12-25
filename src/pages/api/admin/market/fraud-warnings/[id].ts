import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { handleFraudWarning } from "@/lib/market/fraud-warnings";
import { MAX_NOTE } from "@/lib/market/order-text";
import { idParam } from "@/lib/market/seller-api";

const bodySchema = z.object({ note: z.string().max(MAX_NOTE) }).strict();

// POST: say what was decided about a fraud warning. That lifts its payout hold, so it's for Super Admins, like every other hold.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That warning doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await handleFraudWarning({ id, note: parsed.data.note, by: auditBy(req, actor) });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
