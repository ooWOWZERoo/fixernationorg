import type { NextApiRequest, NextApiResponse } from "next";
import { badInput } from "@/lib/market/admin-api";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { deleteShippingProfile, updateShippingProfile } from "@/lib/market/seller-shipping";
import { shippingProfileSchema } from "@/lib/market/shipping-input";

// PATCH: save a shipping profile. DELETE: remove one no listing uses.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH" && req.method !== "DELETE") {
    res.setHeader("Allow", "PATCH, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });
  try {
    if (req.method === "DELETE") {
      await deleteShippingProfile(who, id);
      return res.status(200).json({ deleted: true });
    }
    const parsed = shippingProfileSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    return res.status(200).json({ profile: await updateShippingProfile(who, id, parsed.data) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
