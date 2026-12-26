import type { NextApiRequest, NextApiResponse } from "next";
import { caseRoute, pageParam } from "@/lib/market/case-api";
import { loadShopReviews } from "@/lib/market/reviews";
import { sellerRequest } from "@/lib/market/seller-api";

// GET: the reviews of this shop that are showing, with the shop's reply to each. The whole team can read them.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["GET"]))) return;
  const who = await sellerRequest(req, res, { statuses: ["ACTIVE", "SUSPENDED"] });
  if (!who) return;
  const data = await loadShopReviews(who.ctx.seller.id, pageParam(req.query.page));
  if (!data) return res.status(404).json({ error: "Not found" });
  return res.status(200).json(data);
}
