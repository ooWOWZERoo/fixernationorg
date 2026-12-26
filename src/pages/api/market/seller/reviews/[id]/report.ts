import type { NextApiRequest, NextApiResponse } from "next";
import { sendRuleError } from "@/lib/market/admin-api";
import { caseRoute } from "@/lib/market/case-api";
import { reportReview } from "@/lib/market/reviews";
import { idParam, sellerRequest } from "@/lib/market/seller-api";

// POST: the shop tells our team a review of its own breaks one of the rules. Owners and managers.
// Nothing is hidden by this. An admin decides.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["POST"]))) return;
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That review isn't available." });
  try {
    await reportReview({ userId: who.ctx.userId, email: who.ctx.email, sellerId: who.ctx.seller.id, ip: who.ip }, id, req.body);
    return res.status(201).json({ ok: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
