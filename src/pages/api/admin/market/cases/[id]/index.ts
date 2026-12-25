import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { loadAdminCase } from "@/lib/market/case-admin-views";
import { idParam } from "@/lib/market/seller-api";

// GET: everything about one case, admin notes included. Any admin who isn't on one side of it. The buyer's address isn't in it.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = idParam(req);
  try {
    const found = id && (await loadAdminCase(id, actor));
    if (!found) return res.status(404).json({ error: "That case doesn't exist." });
    return res.status(200).json({ case: found });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
