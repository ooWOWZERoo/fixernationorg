import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { caseBy, caseRoute, respondBody } from "@/lib/market/case-api";
import { sellerRespond } from "@/lib/market/cases";
import { requireCaseParticipant } from "@/lib/market/participant";
import { allowSellerWrite, idParam } from "@/lib/market/seller-api";

// POST: the seller's answer to a case, or that a return came back. Owners and managers only.
// Agreeing to a refund records a proposal. It doesn't refund anybody.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["POST"]))) return;
  const who = await requireCaseParticipant(req, res, idParam(req), { side: "SELLER", sellerRole: "MANAGER", write: true });
  if (!who || !(await allowSellerWrite(res, who.userId))) return;
  const parsed = respondBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await sellerRespond({ caseId: who.caseId, sellerId: who.sellerId, userId: who.userId, ...parsed.data, by: caseBy(req, who) });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
