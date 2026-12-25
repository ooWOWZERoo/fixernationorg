import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { sellerOrderRequest, shipmentBody } from "@/lib/market/fulfilment-api";
import { shipSubOrder } from "@/lib/market/fulfilment";

// POST: the seller ships a paid order. A carrier and a tracking number are required. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerOrderRequest(req, res);
  if (!call) return;
  const parsed = shipmentBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await shipSubOrder({ subOrderId: call.seller.subOrderId, sellerId: call.seller.seller.id, input: parsed.data, by: call.by });
    return res.status(200).json({ status: "SHIPPED" });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
