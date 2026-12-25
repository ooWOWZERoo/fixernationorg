import type { NextApiRequest, NextApiResponse } from "next";
import { badInput } from "@/lib/market/admin-api";
import { createException } from "@/lib/market/availability";
import { exceptionSchema } from "@/lib/market/availability-core";
import { sellerRequest, sendSellerError } from "@/lib/market/seller-api";

// POST: close one day, or open it for different hours.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const parsed = exceptionSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json({ exception: await createException(who, parsed.data) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
