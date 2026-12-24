import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { badInput, sendRuleError } from "@/lib/market/admin-api";
import { marketAudit } from "@/lib/market/audit";
import { acceptSellerAgreement, latestSellerAgreement } from "@/lib/market/documents";
import { isDraftLabelled } from "@/lib/market/draft-label";
import { requireMarketApi } from "@/lib/market/gate";
import { agreementState } from "@/lib/market/onboarding";
import { requireSellerMember } from "@/lib/market/seller-access";

const signSchema = z
  .object({
    documentId: z.string().min(1).max(100),
    bodyHash: z.string().regex(/^[0-9a-f]{64}$/),
    typedName: z.string().trim().min(2, "Type your full name.").max(120),
    agreed: z.literal(true, { errorMap: () => ({ message: "Tick the box to say you agree." }) }),
  })
  .strict();

// GET: the current agreement (anyone on the team). POST: sign it (owner only).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireMarketApi(req, res))) return;

  if (req.method === "GET") {
    const ctx = await requireSellerMember(req, res, "STAFF", { statuses: ["DRAFT", "ACTIVE"] });
    if (!ctx) return;
    const doc = await latestSellerAgreement();
    return res.status(200).json({
      state: agreementState(ctx.seller.agreementAcceptedVersion, doc?.version ?? null),
      document: doc && { id: doc.id, version: doc.version, title: doc.title, body: doc.body, bodyHash: doc.bodyHash, draft: isDraftLabelled(doc.body) },
    });
  }

  if (req.method === "POST") {
    const ctx = await requireSellerMember(req, res, "OWNER", { statuses: ["DRAFT", "ACTIVE"] });
    if (!ctx) return;
    const rl = await checkRateLimit("mkt-agreement:" + ctx.userId, 10, 10 * 60 * 1000);
    if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
    const parsed = signSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const ip = getClientIp(req);
    try {
      const { document, acceptance, created } = await acceptSellerAgreement({
        documentId: parsed.data.documentId,
        bodyHash: parsed.data.bodyHash,
        typedName: parsed.data.typedName,
        userId: ctx.userId,
        sellerId: ctx.seller.id,
        ip,
        userAgent: req.headers["user-agent"]?.slice(0, 500) ?? null,
      });
      if (created) {
        await marketAudit("market.agreement.accepted", {
          actor: { id: ctx.userId, email: ctx.email }, resource: "Seller", resourceId: ctx.seller.id, ip,
          metadata: { documentId: document.id, version: document.version, bodyHash: document.bodyHash, draftText: isDraftLabelled(document.body) },
        });
      }
      return res.status(created ? 201 : 200).json({ version: document.version, acceptedAt: acceptance.acceptedAt });
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
