import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, sendRuleError } from "@/lib/market/admin-api";
import { changeDocValue, loadDocValueStates } from "@/lib/market/doc-values";
import { DOC_VALUE_KEYS, type DocValueKey } from "@/lib/market/doc-values-core";

// The length limit people see comes from parseDocValue(); this one only stops a huge request. Null clears the value.
const bodySchema = z.object({ key: z.enum(DOC_VALUE_KEYS as [DocValueKey, ...DocValueKey[]]), value: z.string().max(5000).nullable() }).strict();

// GET: every document value and whether it's set (any admin).
// POST: set or clear one (Super Admin only). Always audited, in the same transaction.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const actor = await requireStaff(req, res);
    if (!actor) return;
    return res.status(200).json({ values: await loadDocValueStates(), canEdit: actor.adminRole === "SUPER_ADMIN" });
  }

  if (req.method === "POST") {
    const actor = await requireStaff(req, res, { superAdminOnly: true });
    if (!actor) return;
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "That document value isn't recognised." });
    try {
      const changed = await changeDocValue(parsed.data.key, parsed.data.value, { ...auditBy(req, actor), actor: { id: actor.id, email: actor.email, adminRole: actor.adminRole } });
      return res.status(200).json({ values: await loadDocValueStates(), canEdit: true, changed });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
