import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { sellerOrderRequest } from "@/lib/market/fulfilment-api";
import { sendMoneyError } from "@/lib/market/money-api";
import { cancelSubOrder } from "@/lib/market/refund";

export const config = { maxDuration: 60 };

const bodySchema = z.object({ reason: z.string().max(2000) }).strict();

// POST: the seller cancels a paid order they haven't shipped. The buyer gets their money for it back and the stock
// goes back on sale. Owners and managers only, since it moves money. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerOrderRequest(req, res, "MANAGER");
  if (!call) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const { state } = await cancelSubOrder({ subOrderId: call.seller.subOrderId, sellerId: call.seller.seller.id, reason: parsed.data.reason, by: call.by });
    return res.status(200).json({ status: "CANCELED", refund: state });
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
