import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { createCategory, listCategories } from "@/lib/market/categories";
import { createCategorySchema } from "@/lib/market/moderation-input";

// GET: every category with how many listings and subcategories it has. POST: add one.
// Any admin, except that only a Super Admin can set a tax code.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    return res.status(200).json({ categories: await listCategories() });
  }
  if (req.method === "POST") {
    const actor = await requireMarketAdmin(req, res);
    if (!actor) return;
    const parsed = createCategorySchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    try {
      return res.status(201).json({ category: await createCategory(auditBy(req, actor), parsed.data, actor.adminRole === "SUPER_ADMIN") });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }
  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
