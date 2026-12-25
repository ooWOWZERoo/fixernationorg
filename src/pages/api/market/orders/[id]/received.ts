import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { markReceivedByBuyer } from "@/lib/market/fulfilment";
import { MarketRuleError } from "@/lib/market/errors";
import { requireOrderBuyer } from "@/lib/market/participant";
import { idParam } from "@/lib/market/seller-api";
import { checkRateLimit } from "@/lib/rate-limit";

const bodySchema = z.object({ subOrderId: z.string().min(1).max(64) }).strict();

// POST: the buyer says one seller's part of their order arrived. Only the person who placed the order, and only
// once it has shipped. It starts the seller's payout wait. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const buyer = await requireOrderBuyer(req, res, idParam(req));
  if (!buyer) return;
  const rl = await checkRateLimit("mkt-received:" + buyer.userId, 30, 10 * 60_000);
  if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const state = await markReceivedByBuyer({ orderId: buyer.orderId, subOrderId: parsed.data.subOrderId, buyerId: buyer.userId, by: { actor: { id: buyer.userId, email: buyer.email }, ip: getClientIp(req) } });
    return res.status(200).json({ state });
  } catch (err) {
    // Unset payout rules are for an admin to fix, so the buyer isn't told which ones.
    if (err instanceof MarketRuleError && err.code === "rules_not_configured") {
      console.error("[market] a buyer's delivery couldn't be recorded:", err.message);
      return res.status(503).json({ error: "We couldn't record that just now. Please try again later." });
    }
    return sendRuleError(res, err);
  }
}
