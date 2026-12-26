import type { NextApiRequest, NextApiResponse } from "next";
import { sellerBookingRequest } from "@/lib/market/booking-api";
import { completeBooking } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";

// POST: the work is done. Anyone on the team, as with shipping an order.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerBookingRequest(req, res);
  if (!call) return;
  try {
    return res.status(200).json(await completeBooking(call));
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
