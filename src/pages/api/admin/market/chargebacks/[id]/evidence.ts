import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin } from "@/lib/market/admin-api";
import { prefillEvidence, saveEvidence } from "@/lib/market/chargeback-actions";
import { EVIDENCE_MAX_CHARS, FORM_FIELDS } from "@/lib/market/evidence";
import type { EvidenceField } from "@/lib/market/gateway/types";
import { sendMoneyError } from "@/lib/market/money-api";
import { idParam } from "@/lib/market/seller-api";

export const config = { maxDuration: 60, api: { bodyParser: { sizeLimit: "2mb" } } };

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("prefill") }).strict(),
  z.object({ action: z.literal("save"), version: z.number().int().min(0), fields: z.record(z.enum(FORM_FIELDS as [EvidenceField, ...EvidenceField[]]), z.string().max(EVIDENCE_MAX_CHARS * 2)) }).strict(),
]);

// POST: fill the evidence in from the order, or save it as a draft. The bank doesn't get anything from here. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = idParam(req);
  if (!id) return res.status(404).json({ error: "That dispute doesn't exist." });
  const parsed = bodySchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  try {
    if (parsed.data.action === "prefill") return res.status(200).json({ fields: await prefillEvidence({ id, by: auditBy(req, actor) }) });
    return res.status(200).json(await saveEvidence({ id, fields: parsed.data.fields, version: parsed.data.version, by: auditBy(req, actor) }));
  } catch (err) {
    return sendMoneyError(res, err);
  }
}
