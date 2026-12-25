import type { NextApiRequest, NextApiResponse } from "next";
import { auditBy, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { resendInvite, revokeInvite } from "@/lib/market/invites";
import { onPreviewSite } from "@/lib/market/preview-env";

// POST: send again with a new link. DELETE: revoke. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST" && req.method !== "DELETE") {
    res.setHeader("Allow", "POST, DELETE");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = String(req.query.id);
  try {
    if (req.method === "DELETE") {
      await revokeInvite(id, auditBy(req, actor));
      return res.status(200).json({ ok: true });
    }
    const r = await resendInvite(id, auditBy(req, actor));
    return res.status(200).json({
      kind: "invitation",
      invitation: { id: r.invitation.id, email: r.invitation.email, expiresAt: r.invitation.expiresAt },
      inviteUrl: r.inviteUrl, emailSent: r.emailSent, emailSimulated: onPreviewSite(),
    });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
