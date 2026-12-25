import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { syncAllChargebacks } from "@/lib/market/chargebacks";
import { getGateway } from "@/lib/market/gateway";
import { sendMoneyError } from "@/lib/market/money-api";

export const config = { maxDuration: 60 };

// POST: read every dispute again from Stripe, and do what follows from it. The same run as every day's. It can
// take money back from a seller for a dispute that was lost, so it's for Super Admins.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const parsed = z.object({}).strict().safeParse(req.body || {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json(await syncAllChargebacks(getGateway, { by: auditBy(req, actor) }));
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
