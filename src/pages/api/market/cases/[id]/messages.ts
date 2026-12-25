import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { caseRoute, messageBody } from "@/lib/market/case-api";
import { postMessage } from "@/lib/market/cases";
import { requireCaseParticipant } from "@/lib/market/participant";
import { idParam } from "@/lib/market/seller-api";

// POST: write on a case, as its buyer or anyone on the seller's team. 30 an hour. Messages can't be edited or deleted.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["POST"]))) return;
  const who = await requireCaseParticipant(req, res, idParam(req), { write: true });
  if (!who) return;
  const parsed = messageBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await postMessage({ caseId: who.caseId, who: who.side === "BUYER" ? { side: "BUYER", buyerId: who.userId } : { side: "SELLER", sellerId: who.sellerId, userId: who.userId }, body: parsed.data.body });
    return res.status(201).json({ ok: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
