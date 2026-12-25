import type { NextApiRequest, NextApiResponse } from "next";
import { sellerBookingRequest } from "@/lib/market/booking-api";
import { markNoShow } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";

// POST: the buyer wasn't there, so the seller keeps the deposit. Owner or manager, because it costs the buyer money.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerBookingRequest(req, res, "MANAGER");
  if (!call) return;
  try {
    await markNoShow(call);
    return res.status(200).json({ ok: true });
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
