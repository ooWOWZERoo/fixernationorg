import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { addNote } from "@/lib/market/case-decisions";
import { idParam } from "@/lib/market/seller-api";

const bodySchema = z.object({ body: z.string().max(5000) }).strict();

// POST: add a note only admins can read. Any admin who isn't on one side of the case. Like every case message, it can't be edited or deleted.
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
    await addNote({ caseId, body: parsed.data.body, by: auditBy(req, actor) });
    return res.status(201).json({ ok: true });
  } catch (err) {
    return sendRuleError(res, err);
  }
}
