import type { NextApiRequest, NextApiResponse } from "next";
import { sendRuleError } from "@/lib/market/admin-api";
import { caseBy, caseRoute, requireUser } from "@/lib/market/case-api";
import { MarketRuleError } from "@/lib/market/errors";
import { loadBuyerReviews, submitReview } from "@/lib/market/reviews";

// GET: what this buyer can still review, and the reviews they've written.
// POST: one review of one order line they bought. Whether they may, and whether it's a verified purchase, is worked out
// from the order on the server. Nothing in the request can set it. 10 a day.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["GET", "POST"]))) return;
  const who = await requireUser(req, res);
  if (!who) return;
  try {
    if (req.method === "GET") {
      const data = await loadBuyerReviews(who.userId);
      if (!data) throw new MarketRuleError("reviews_off", "Reviews aren't open yet.", 404);
      return res.status(200).json(data);
    }
    const body = typeof req.body === "object" && req.body !== null ? (req.body as Record<string, unknown>) : {};
    const lineId = typeof body.lineId === "string" && body.lineId.length > 0 && body.lineId.length <= 64 ? body.lineId : null;
    if (!lineId) return res.status(400).json({ error: "Choose what you're reviewing.", code: "review_invalid" });
    const done = await submitReview({ id: who.userId, email: who.email }, lineId, body, { ip: caseBy(req, who).ip });
    return res.status(201).json(done);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
