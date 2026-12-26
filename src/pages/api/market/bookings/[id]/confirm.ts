import type { NextApiRequest, NextApiResponse } from "next";
import { buyerBookingRequest } from "@/lib/market/booking-api";
import { confirmDone } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";

// POST: say the work is done. It's recorded and changes no dates.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await buyerBookingRequest(req, res);
  if (!call) return;
  try {
    await confirmDone({ bookingId: call.bookingId, buyerId: call.buyer.id, by: call.by });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
