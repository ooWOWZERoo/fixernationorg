import type { NextApiRequest, NextApiResponse } from "next";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { listingView, unpublishListing } from "@/lib/market/seller-listings";

// POST: take a live listing off the shop.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });
  try {
    return res.status(200).json({ listing: listingView(await unpublishListing(who, id)) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
