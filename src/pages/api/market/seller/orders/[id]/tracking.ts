import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { correctTracking } from "@/lib/market/fulfilment";
import { sellerOrderRequest, shipmentBody } from "@/lib/market/fulfilment-api";

// POST: the seller corrects the carrier or tracking number, until the order is delivered. Every change is kept.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerOrderRequest(req, res);
  if (!call) return;
  const parsed = shipmentBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const changed = await correctTracking({ subOrderId: call.seller.subOrderId, sellerId: call.seller.seller.id, input: parsed.data, by: call.by });
    return res.status(200).json({ changed });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
