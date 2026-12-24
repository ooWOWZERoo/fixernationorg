import type { NextApiRequest, NextApiResponse } from "next";
import { auditAs, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { publishDocument } from "@/lib/market/documents";

// POST: publish a draft (Super Admin only). The text can't be changed afterwards.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  try {
    const { document, retiredVersions } = await publishDocument(String(req.query.id));
    await auditAs(req, actor, "market.document.published", "MarketDocument", document.id, {
      kind: document.kind,
      version: document.version,
      bodyHash: document.bodyHash,
      retiredVersions,
    });
    return res.status(200).json({ document });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
