import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { approve, finishDecision, previewApproval } from "@/lib/market/case-decisions";
import { sendMoneyError } from "@/lib/market/money-api";
import { idParam } from "@/lib/market/seller-api";

export const config = { maxDuration: 60 };

const decisionId = z.string().min(1).max(64);
const cents = z.number().int().min(0).max(100_000_000);
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), decisionId, waive: z.boolean() }).strict(),
  // Null means the seller carries the card fee. Anything else is why we do.
  z.object({ action: z.literal("confirm"), decisionId, waiverReason: z.string().max(2000).nullable(), expectedCents: cents, expectedPlatformCents: cents }).strict(),
  z.object({ action: z.literal("finish"), decisionId }).strict(),
]);

// POST: show what approving a recommendation would do, approve it, or finish one that was cut off. Super Admin only
// (OD9), and never on their own shop's case. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res, { superAdminOnly: true });
  if (!actor) return;
  const caseId = idParam(req);
  if (!caseId) return res.status(404).json({ error: "That case doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  const a = { ...parsed.data, caseId, by: auditBy(req, actor) };
  try {
    if (a.action === "preview") return res.status(200).json({ preview: await previewApproval(a) });
    return res.status(200).json({ result: a.action === "confirm" ? await approve(a) : await finishDecision(a) });
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
