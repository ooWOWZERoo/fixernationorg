import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { buyerBookingRequest } from "@/lib/market/booking-api";
import { cancelBooking } from "@/lib/market/booking-lifecycle";
import { sendMoneyError } from "@/lib/market/money-api";

export const config = { maxDuration: 60 };

/** `expected` is what the page said would happen to the deposit. */
const bodySchema = z.object({ expected: z.enum(["refund", "deposit_kept"]), reason: z.string().max(500).nullish() }).strict();

// POST: cancel your own booking.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await buyerBookingRequest(req, res);
  if (!call) return;
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    const { expected, reason } = parsed.data;
    return res.status(200).json(await cancelBooking({ bookingId: call.bookingId, who: { side: "BUYER", buyerId: call.buyer.id }, reason: reason ?? null, expected, by: call.by }));
  } catch (err) {
    return sendMoneyError(res, err, { forAdmin: false });
  }
}
