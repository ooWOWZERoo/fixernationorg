import type { NextApiRequest, NextApiResponse } from "next";
import { sendRuleError } from "@/lib/market/admin-api";
import { sellerOrderRequest } from "@/lib/market/fulfilment-api";
import { acceptSubOrder } from "@/lib/market/fulfilment";

// POST: the seller accepts a paid order. [id] is their part of the order. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerOrderRequest(req, res);
  if (!call) return;
  try {
    await acceptSubOrder({ subOrderId: call.seller.subOrderId, sellerId: call.seller.seller.id, by: call.by });
    return res.status(200).json({ status: "ACCEPTED" });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
