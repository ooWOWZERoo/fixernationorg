import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { sellerBookingRequest } from "@/lib/market/booking-api";
import { cancelBooking } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";

export const config = { maxDuration: 60 };

const bodySchema = z.object({ reason: z.string().max(500) }).strict();

// POST: cancel and give the buyer everything back. Owner or manager, as with canceling an order.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await sellerBookingRequest(req, res, "MANAGER");
  if (!call) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json(await cancelBooking({ bookingId: call.bookingId, who: { side: "SELLER", sellerId: call.sellerId }, reason: parsed.data.reason, expected: "refund", by: call.by }));
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
