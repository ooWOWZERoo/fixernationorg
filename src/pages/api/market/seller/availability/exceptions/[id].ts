import type { NextApiRequest, NextApiResponse } from "next";
import { deleteException } from "@/lib/market/availability";
import { idParam, sellerRequest, sendSellerError } from "@/lib/market/seller-api";

// DELETE: the day goes back to the weekly hours.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "DELETE") {
    res.setHeader("Allow", "DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "Not found" });
  try {
    await deleteException(who, id);
    return res.status(200).json({ deleted: true });
  } catch (err) {
    return sendSellerError(res, err);
  }
}
