import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { listingView, updateVariant } from "@/lib/market/seller-listings";

const bodySchema = z
  .object({ stockQty: z.number().int().min(0).max(1_000_000).nullable().optional(), active: z.boolean().optional() })
  .strict()
  .refine((v) => v.stockQty !== undefined || v.active !== undefined, "Send stockQty or active.");

// PATCH: change one option's stock, or turn it on or off. No new review is needed for either.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PATCH") {
    res.setHeader("Allow", "PATCH");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  const variantId = idParam(req, "variantId");
  if (!id || !variantId) return res.status(404).json({ error: "Not found" });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json({ listing: listingView(await updateVariant(who, id, variantId, parsed.data)) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
