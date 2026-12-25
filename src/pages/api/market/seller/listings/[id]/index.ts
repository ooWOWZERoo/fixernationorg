import type { NextApiRequest, NextApiResponse } from "next";
import { onPreviewSite } from "@/lib/market/preview-env";
import { badInput } from "@/lib/market/admin-api";
import { listingSchema } from "@/lib/market/listing-input";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";
import { deleteListing, getListing, listingReadiness, listingView, saveListing } from "@/lib/market/seller-listings";

// GET: one listing, with what's still missing before it can be submitted.
// PATCH: save the whole form. DELETE: remove a draft that was never published.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!["GET", "PATCH", "DELETE"].includes(req.method ?? "")) {
    res.setHeader("Allow", "GET, PATCH, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });

  try {
    if (req.method === "GET") {
      const row = await getListing(who.ctx.seller.id, id);
      if (!row) return res.status(404).json({ error: "That listing doesn't exist." });
      return res.status(200).json({ listing: listingView(row), problems: await listingReadiness(who.ctx.seller.id, row) });
    }
    if (req.method === "DELETE") {
      await deleteListing(who, id);
      return res.status(200).json({ deleted: true });
    }
    const parsed = listingSchema({ preview: onPreviewSite() }).safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { listing, fromStatus, material } = await saveListing(who, id, parsed.data);
    return res.status(200).json({ listing: listingView(listing), fromStatus, material, problems: await listingReadiness(who.ctx.seller.id, listing) });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
