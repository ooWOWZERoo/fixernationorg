import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { deleteCategory, updateCategory } from "@/lib/market/categories";
import { updateCategorySchema } from "@/lib/market/moderation-input";

// PATCH: rename, move, turn on or off, or change the tax code. DELETE: remove an empty category.
// Any admin, except that only a Super Admin can change a tax code.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "PATCH" && req.method !== "DELETE") {
    res.setHeader("Allow", "PATCH, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (id.length === 0 || id.length > 64) return res.status(404).json({ error: "That category doesn't exist." });
  const by = auditBy(req, actor);
  try {
    if (req.method === "DELETE") {
      await deleteCategory(by, id);
      return res.status(200).json({ ok: true });
    }
    const parsed = updateCategorySchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    return res.status(200).json({ category: await updateCategory(by, id, parsed.data, actor.adminRole === "SUPER_ADMIN") });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
