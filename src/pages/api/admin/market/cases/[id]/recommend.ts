import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { recommend } from "@/lib/market/case-decisions";
import { idParam } from "@/lib/market/seller-api";

const bodySchema = z.object({
  outcome: z.enum(["REFUND_FULL", "REFUND_PARTIAL", "REPLACEMENT", "NO_REFUND"]),
  cents: z.number().int().min(1).max(100_000_000).nullable(),
  reason: z.string().max(5000),
  overrideReason: z.string().max(2000).nullable(),
}).strict();

// POST: recommend how to settle a case. Any admin who isn't on one side of it (OD9). Moves nothing.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const caseId = idParam(req);
  if (!caseId) return res.status(404).json({ error: "That case doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    return res.status(201).json(await recommend({ caseId, input: parsed.data, by: auditBy(req, actor) }));
  } catch (err) {
    return sendRuleError(res, err);
  }
}
