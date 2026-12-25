import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { markDeliveredByAdmin } from "@/lib/market/fulfilment";
import { idParam } from "@/lib/market/seller-api";

const bodySchema = z.object({ subOrderId: z.string().min(1).max(64), reason: z.string().max(2000) }).strict();

// POST: an admin marks one seller's shipped part of an order as delivered, with a reason. Any admin. Always audited
// (the audit entry is written with the change). Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const orderId = idParam(req);
  if (!orderId) return res.status(404).json({ error: "That order doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const state = await markDeliveredByAdmin({ orderId, subOrderId: parsed.data.subOrderId, reason: parsed.data.reason, by: auditBy(req, actor) });
    return res.status(200).json({ state });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
