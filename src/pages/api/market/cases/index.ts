import type { NextApiRequest, NextApiResponse } from "next";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { caseBy, caseRoute, openBody, pageParam, requireUser } from "@/lib/market/case-api";
import { loadBuyerCases } from "@/lib/market/case-views";
import { openCase } from "@/lib/market/cases";

// GET: the signed-in buyer's own cases. POST: open one on something they bought. 5 a day.
// A case is a request. It puts the seller's payout for that part of the order on hold and moves no money.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["GET", "POST"]))) return;
  const who = await requireUser(req, res);
  if (!who) return;
  if (req.method === "GET") return res.status(200).json(await loadBuyerCases(who.userId, pageParam(req.query.page)));
  const parsed = openBody.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json(await openCase({ buyerId: who.userId, input: parsed.data, by: caseBy(req, who) }));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
