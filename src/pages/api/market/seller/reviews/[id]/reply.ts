import type { NextApiRequest, NextApiResponse } from "next";
import { sendRuleError } from "@/lib/market/admin-api";
import { caseRoute } from "@/lib/market/case-api";
import { replyToReview } from "@/lib/market/reviews";
import { idParam, sellerRequest } from "@/lib/market/seller-api";

// POST: the shop's one reply to a review of its own. Owners and managers. Checked before it shows, when reviews are.
// A shop can reply, and it can report a review, but it can't change, hide or delete one.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["POST"]))) return;
  const who = await sellerRequest(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That review isn't available." });
  try {
    return res.status(201).json(await replyToReview({ userId: who.ctx.userId, email: who.ctx.email, sellerId: who.ctx.seller.id, ip: who.ip }, id, req.body));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
