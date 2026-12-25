import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { buyerActionBody, caseBy, caseRoute } from "@/lib/market/case-api";
import { buyerAct } from "@/lib/market/cases";
import { requireCaseParticipant } from "@/lib/market/participant";
import { idParam } from "@/lib/market/seller-api";
import { checkRateLimit } from "@/lib/rate-limit";

// POST: what the buyer can do with their case: send the item back, ask our team to step in, or withdraw it.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["POST"]))) return;
  const who = await requireCaseParticipant(req, res, idParam(req), { side: "BUYER" });
  if (!who) return;
  const rl = await checkRateLimit("mkt-case-action:" + who.userId, 30, 10 * 60_000);
  if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
  const parsed = buyerActionBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    await buyerAct({ caseId: who.caseId, buyerId: who.userId, ...parsed.data, by: caseBy(req, who) });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
