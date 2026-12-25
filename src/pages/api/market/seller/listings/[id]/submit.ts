import type { NextApiRequest, NextApiResponse } from "next";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { listingView, submitListing } from "@/lib/market/seller-listings";

// POST: send a draft for review. Everything the go-live gate needs is checked again here.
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
    const result = await submitListing(who, id);
    if (!result.ok) return res.status(422).json({ error: "This listing isn't ready to send yet.", code: "not_ready", problems: result.problems });
    return res.status(200).json({ listing: listingView(result.listing) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
