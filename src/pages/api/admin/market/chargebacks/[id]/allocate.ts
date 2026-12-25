import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { allocateChargeback } from "@/lib/market/chargeback-actions";
import { sendMoneyError } from "@/lib/market/money-api";
import { idParam } from "@/lib/market/seller-api";

export const config = { maxDuration: 60 };

const bodySchema = z.object({ amounts: z.array(z.object({ subOrderId: z.string().min(1).max(64), amountCents: z.number().int().min(0).max(100_000_000) }).strict()).min(1).max(100) }).strict();

// POST: how much of the disputed amount belongs to each seller. It decides who pays when the dispute is lost, so it's for Super Admins.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That dispute doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await allocateChargeback({ id, amounts: parsed.data.amounts, by: auditBy(req, actor) });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
