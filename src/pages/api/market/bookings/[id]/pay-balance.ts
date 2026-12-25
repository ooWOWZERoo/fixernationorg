import type { NextApiRequest, NextApiResponse } from "next";
import { buyerBookingRequest } from "@/lib/market/booking-api";
import { payBalance } from "@/lib/market/booking-balance";
import { sendBuyerError } from "@/lib/market/checkout-api";
import { getMarketFlags } from "@/lib/market/flags";
import { getGateway } from "@/lib/market/gateway";

// POST: the page to pay the rest of a booking on, or word that it's already paid.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const call = await buyerBookingRequest(req, res);
  if (!call) return;
  try {
    const [gateway, flags] = await Promise.all([getGateway(), getMarketFlags()]);
    return res.status(200).json(await payBalance(call, { gateway, automaticTax: flags.automaticTax }));
  } catch (err) {
    return sendBuyerError(res, "balance payment", err, "Payments aren't working right now, and you haven't been charged. Try again later.");
  }
}
