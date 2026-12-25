import type { NextApiRequest, NextApiResponse } from "next";
import { caseRoute } from "@/lib/market/case-api";
import { loadCase } from "@/lib/market/case-views";
import { requireCaseParticipant } from "@/lib/market/participant";
import { idParam } from "@/lib/market/seller-api";

// GET: one case, as its buyer or its seller's team sees it. Everyone else gets a 404.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await caseRoute(req, res, ["GET"]))) return;
  const who = await requireCaseParticipant(req, res, idParam(req));
  if (!who) return;
  const c = await loadCase(who.caseId, who);
  return c ? res.status(200).json({ case: c }) : res.status(404).json({ error: "Not found" });
}
