// Shared by the cart and checkout handlers.
import type { NextApiResponse } from "next";
import { errorKind } from "./connect-errors";
import { BuyerError } from "./errors";

/** Buyers only see messages written for them. Setup problems and Stripe errors are logged by kind. */
export function sendBuyerError(res: NextApiResponse, where: string, err: unknown, unavailable = "Checkout isn't working right now. Your cart is still here. Try again later."): void {
  if (err instanceof BuyerError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error("[market] " + where + " failed:", errorKind(err));
  res.status(503).json({ error: unavailable, code: "checkout_unavailable" });
}
