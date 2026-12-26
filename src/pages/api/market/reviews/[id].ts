import type { NextApiRequest, NextApiResponse } from "next";
import { sendRuleError } from "@/lib/market/admin-api";
import { caseBy, caseRoute, requireUser } from "@/lib/market/case-api";
import { editReview } from "@/lib/market/reviews";
import { idParam } from "@/lib/market/seller-api";

// PATCH: the writer changes their review, once, within the edit window. A review that was checked is checked again.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["PATCH"]))) return;
  const who = await requireUser(req, res);
  if (!who) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That review isn't available." });
  try {
    return res.status(200).json(await editReview({ id: who.userId, email: who.email }, id, req.body, { ip: caseBy(req, who).ip }));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
