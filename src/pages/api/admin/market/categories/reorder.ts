import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { reorderCategories } from "@/lib/market/categories";
import { reorderSchema } from "@/lib/market/moderation-input";

// POST: set the order of one group of sibling categories. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const parsed = reorderSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json({ categories: await reorderCategories(auditBy(req, actor), parsed.data.parentId, parsed.data.ids) });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
