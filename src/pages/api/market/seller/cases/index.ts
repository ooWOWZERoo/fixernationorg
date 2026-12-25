import type { NextApiRequest, NextApiResponse } from "next";
import { caseRoute, pageParam } from "@/lib/market/case-api";
import { loadSellerCases } from "@/lib/market/case-views";
import { sellerRequest } from "@/lib/market/seller-api";

// GET: cases about this seller's orders. The whole team can read them. ?view=all adds the finished ones.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["GET"]))) return;
  const who = await sellerRequest(req, res, { statuses: ["ACTIVE", "SUSPENDED"] });
  if (!who) return;
  return res.status(200).json(await loadSellerCases(who.ctx.seller.id, req.query.view === "all" ? "all" : "open", pageParam(req.query.page)));
}
