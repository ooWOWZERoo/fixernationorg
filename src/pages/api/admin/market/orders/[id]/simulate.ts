import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { idParam } from "@/lib/market/seller-api";
import { loadSimulatedGateway, simulateEvent, simulateFeeReport, simulatePayment } from "@/lib/market/simulate-payment";

const bodySchema = z.object({ action: z.enum(["pay", "pay_fee_pending", "report_fee", "dispute", "inquiry", "fraud_warning", "refund"]) }).strict();

// POST: try out what Stripe can do to a test order. A 404 unless this site runs the simulated Stripe. Any admin. Always audited.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const gateway = await loadSimulatedGateway();
  const orderId = idParam(req);
  if (!gateway || !orderId) return res.status(404).json({ error: "Not found" });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const { action } = parsed.data;
  const by = auditBy(req, actor);
  try {
    if (action === "report_fee") await simulateFeeReport(gateway, { orderId, by });
    else if (action !== "pay" && action !== "pay_fee_pending") await simulateEvent(gateway, { orderId, kind: action, by });
    else await simulatePayment(gateway, { orderId, feePending: action === "pay_fee_pending", late: true, by });
    return res.status(200).json({ done: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
