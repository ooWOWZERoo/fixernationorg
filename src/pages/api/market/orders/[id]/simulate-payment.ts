import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { requireOrderBuyer } from "@/lib/market/participant";
import { idParam } from "@/lib/market/seller-api";
import { loadSimulatedGateway, simulatePayment } from "@/lib/market/simulate-payment";
import { checkRateLimit } from "@/lib/rate-limit";

const bodySchema = z.object({ feePending: z.boolean().default(false) }).strict();

// POST: pay for your own waiting test order. A 404 unless this site runs the simulated Stripe.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const gateway = await loadSimulatedGateway();
  if (!gateway) return res.status(404).json({ error: "Not found" });
  const buyer = await requireOrderBuyer(req, res, idParam(req));
  if (!buyer) return;
  const rl = await checkRateLimit("mkt-simulate:" + buyer.userId, 20, 60_000);
  if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a minute and try again." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const state = await simulatePayment(gateway, { orderId: buyer.orderId, feePending: parsed.data.feePending, by: { actor: { id: buyer.userId, email: buyer.email }, ip: getClientIp(req) } });
    return res.status(200).json({ state });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
