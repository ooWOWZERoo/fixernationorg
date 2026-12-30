import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { DOC_KINDS } from "@/lib/market/doc-values-core";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { createDocumentDraft } from "@/lib/market/documents";

const kind = z.enum(DOC_KINDS);
const querySchema = z.object({ kind: kind.optional(), id: z.string().min(1).max(64).optional() });
// The body isn't trimmed or tidied. Its {{markers}} are filled in when it's saved, and the hash of that text is what people accept.
const draftSchema = z
  .object({
    kind,
    title: z.string().trim().min(1, "Enter a title.").max(200),
    body: z.string().max(200_000).refine((v) => v.trim().length > 0, "Enter the document text."),
  })
  .strict();

// GET: every version without its text, or one version with it (?id=). Each carries draftLabelled, read from the first few lines of the text. POST: save a new draft version. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return badInput(res, parsed.error);
    if (parsed.data.id) {
      const document = await db.marketDocument.findUnique({ where: { id: parsed.data.id } });
      if (!document) return res.status(404).json({ error: "That document doesn't exist." });
      return res.status(200).json({ document: { ...document, draftLabelled: isDraftLabelled(document.body) } });
    }
    const rows = await db.marketDocument.findMany({
      where: { kind: parsed.data.kind },
      orderBy: [{ kind: "asc" }, { version: "desc" }],
      select: { id: true, kind: true, version: true, title: true, body: true, bodyHash: true, status: true, publishedAt: true, createdBy: true, createdAt: true, _count: { select: { acceptances: true } } },
    });
    // The text is only read here to look for the draft label; it is not sent.
    const documents = rows.map(({ body, ...rest }) => ({ ...rest, draftLabelled: isDraftLabelled(body) }));
    return res.status(200).json({ documents });
  }

  if (req.method === "POST") {
    const actor = await requireMarketAdmin(req, res);
    if (!actor) return;
    const parsed = draftSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    try {
      const document = await createDocumentDraft(parsed.data, { ...auditBy(req, actor), actor: { id: actor.id, email: actor.email } });
      return res.status(201).json({ document });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
