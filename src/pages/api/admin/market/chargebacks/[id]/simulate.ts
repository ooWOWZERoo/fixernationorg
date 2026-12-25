import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { sendMoneyError } from "@/lib/market/money-api";
import { idParam } from "@/lib/market/seller-api";
import { BANK_DECISIONS, loadSimulatedGateway, simulateBank } from "@/lib/market/simulate-payment";

export const config = { maxDuration: 60 };

const bodySchema = z.object({ what: z.enum(BANK_DECISIONS) }).strict();

// POST: what the buyer's bank does next with a test dispute. A 404 unless this site runs the simulated Stripe. Any admin. Always audited.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const gateway = await loadSimulatedGateway();
  if (!gateway) return res.status(404).json({ error: "Not found" });
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That dispute doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await simulateBank(gateway, { chargebackId: id, what: parsed.data.what, by: auditBy(req, actor) });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
