import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, badInput, requireMarketAdmin, sendRuleError } from "@/lib/market/admin-api";
import { inviteStatus } from "@/lib/market/invite-rules";
import { inviteSeller } from "@/lib/market/invites";
import { onPreviewSite } from "@/lib/market/preview-env";
import { sellerInviteSchema } from "@/lib/market/seller-input";

const PAGE_SIZE = 10;
const querySchema = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) });

// GET: invitations, newest first. POST: invite someone to sell. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return badInput(res, parsed.error);
    const [total, rows] = await Promise.all([
      db.sellerInvitation.count(),
      db.sellerInvitation.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (parsed.data.page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        // Never the token hash.
        select: { id: true, email: true, displayName: true, tier: true, isTest: true, status: true, expiresAt: true, sentAt: true, acceptedAt: true, sellerId: true, createdAt: true },
      }),
    ]);
    const now = new Date();
    return res.status(200).json({ invitations: rows.map((r) => ({ ...r, status: inviteStatus(r, now) })), total, page: parsed.data.page, pageSize: PAGE_SIZE });
  }

  if (req.method === "POST") {
    const actor = await requireMarketAdmin(req, res);
    if (!actor) return;
    const parsed = sellerInviteSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    try {
      const r = await inviteSeller(parsed.data, actor.id, auditBy(req, actor));
      const mail = { emailSent: r.emailSent, emailSimulated: onPreviewSite() };
      return res.status(201).json(
        r.kind === "seller"
          ? { kind: r.kind, seller: { id: r.seller.id, displayName: r.seller.displayName }, ...mail }
          : { kind: r.kind, invitation: { id: r.invitation.id, email: r.invitation.email, expiresAt: r.invitation.expiresAt }, inviteUrl: r.inviteUrl, ...mail },
      );
    } catch (err) {
      return sendRuleError(res, err);
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
