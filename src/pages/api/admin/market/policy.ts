import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, sendRuleError } from "@/lib/market/admin-api";
import { changePolicy, loadPolicyStates } from "@/lib/market/policy";
import { POLICY_KEYS, POLICY_DEFS } from "@/lib/market/policy-core";

// A null value clears the policy, which switches the feature that needs it off again.
const bodySchema = z.object({ key: z.enum(POLICY_KEYS as [string, ...string[]]), value: z.string().max(200).nullable() }).strict();

// GET: every M5 policy and whether it's set (any admin).
// POST: set or clear one (Super Admin only). Always audited, in the same transaction.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const actor = await requireStaff(req, res);
    if (!actor) return;
    return res.status(200).json({ policies: await loadPolicyStates(), canEdit: actor.adminRole === "SUPER_ADMIN" });
  }

  if (req.method === "POST") {
    const actor = await requireStaff(req, res, { superAdminOnly: true });
    if (!actor) return;
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "That policy isn't recognised." });
    const key = parsed.data.key as keyof typeof POLICY_DEFS;
    try {
      const changed = await changePolicy(key, parsed.data.value, { ...auditBy(req, actor), actor: { id: actor.id, email: actor.email, adminRole: actor.adminRole } });
      return res.status(200).json({ policies: await loadPolicyStates(), canEdit: true, changed });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
