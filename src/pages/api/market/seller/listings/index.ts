import type { NextApiRequest, NextApiResponse } from "next";
import { onPreviewSite } from "@/lib/market/preview-env";
import { badInput } from "@/lib/market/admin-api";
import { listingSchema } from "@/lib/market/listing-input";
import { sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { createListing, listSellerListings, listingView } from "@/lib/market/seller-listings";

// GET: this seller's listings. POST: start a new one (always a draft).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;

  if (req.method === "GET") return res.status(200).json({ listings: await listSellerListings(who.ctx.seller.id) });

  const parsed = listingSchema({ preview: onPreviewSite() }).safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json({ listing: listingView(await createListing(who, parsed.data)) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
