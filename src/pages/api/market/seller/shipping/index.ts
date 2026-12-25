import type { NextApiRequest, NextApiResponse } from "next";
import { badInput } from "@/lib/market/admin-api";
import { sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { createShippingProfile, listShippingProfiles } from "@/lib/market/seller-shipping";
import { shippingProfileSchema } from "@/lib/market/shipping-input";

// GET: this seller's shipping profiles. POST: add one.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  if (req.method === "GET") return res.status(200).json({ profiles: await listShippingProfiles(who.ctx.seller.id) });
  const parsed = shippingProfileSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json({ profile: await createShippingProfile(who, parsed.data) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
