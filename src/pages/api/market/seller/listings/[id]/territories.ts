import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput } from "@/lib/market/admin-api";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { listingView, setListingTerritories } from "@/lib/market/seller-listings";

const bodySchema = z.object({ territoryIds: z.array(z.string().min(1).max(64)).max(100) }).strict();

// PUT: the places a service is offered. Replaces the whole list.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "PUT") {
    res.setHeader("Allow", "PUT");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json({ listing: listingView(await setListingTerritories(who, id, parsed.data.territoryIds)) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
