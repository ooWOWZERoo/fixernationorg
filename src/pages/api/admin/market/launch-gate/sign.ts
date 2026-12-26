import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { badInput, auditBy, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { loadGate, signGateItem, withdrawGateItem } from "@/lib/market/launch-gate";
import type { GateItem } from "@/lib/market/gate-core";

const text = z.string().max(4000);
const bodySchema = z.object({
  item: z.number().int().min(1).max(6),
  action: z.enum(["sign", "withdraw"]),
  evidence: text,
  reference: text.nullish(),
  rollbackTarget: z.string().max(500).nullish(),
}).strict();

// POST: sign one launch gate item on this site, or take a sign-off back. Super Admin only. It turns nothing on or off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const parsed = bodySchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  const { action, item, evidence, reference = null, rollbackTarget = null } = parsed.data;
  const input = { item: item as GateItem, evidence, reference, rollbackTarget, by: { ...auditBy(req, actor), actor: { id: actor.id, email: actor.email, adminRole: actor.adminRole } } };
  try {
    await (action === "sign" ? signGateItem(input) : withdrawGateItem(input));
  } catch (err) {
    return sendRuleError(res, err);
  }
  return res.status(200).json(await loadGate({ probe: true }));
}
