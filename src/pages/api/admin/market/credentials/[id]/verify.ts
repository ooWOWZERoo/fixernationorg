import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { credentialDecisionSchema } from "@/lib/market/credential-rules";
import { decideCredential } from "@/lib/market/credentials";

// POST: verify, reject or revoke one credential. Any admin, but not for a shop they own or work for. Verifying needs
// where they checked and what they saw, plus the expiry day. The seller is told afterwards.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = typeof req.query.id === "string" ? req.query.id : "";
  if (id.length === 0 || id.length > 64) return res.status(404).json({ error: "That credential doesn't exist." });
  const parsed = credentialDecisionSchema.safeParse(req.body);
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(200).json({ credential: await decideCredential(auditBy(req, actor), actor.id, id, parsed.data) });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
