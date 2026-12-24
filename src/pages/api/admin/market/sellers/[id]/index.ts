import type { NextApiRequest, NextApiResponse } from "next";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditAs, badInput, requireMarketAdmin, uniqueConflict } from "@/lib/market/admin-api";
import { sellerProfileShape } from "@/lib/market/seller-input";
import { canChangeStatus } from "@/lib/market/seller-rules";

const patchSchema = z
  .object({
    ...sellerProfileShape,
    status: z.enum(["ACTIVE", "SUSPENDED", "CLOSED"]),
    suspendedReason: z.string().trim().min(1, "Give a reason.").max(1000),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.")
  .refine((v) => (v.status === "SUSPENDED") === (v.suspendedReason !== undefined), "A reason is needed to suspend a seller, and only then.");

const detail = {
  owner: { select: { id: true, name: true, email: true } },
  members: { orderBy: { createdAt: "asc" }, include: { user: { select: { id: true, name: true, email: true } } } },
} satisfies Prisma.SellerInclude;

// GET: one seller with its team. PATCH: edit the profile, or activate, suspend, reinstate or close. Any admin.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.query.id);

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const seller = await db.seller.findUnique({ where: { id }, include: detail });
    if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
    return res.status(200).json({ seller });
  }

  if (req.method === "PATCH") {
    const actor = await requireMarketAdmin(req, res);
    if (!actor) return;
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { status, suspendedReason, ...profile } = parsed.data;

    const before = await db.seller.findUnique({ where: { id } });
    if (!before) return res.status(404).json({ error: "That seller doesn't exist." });
    if (status && !canChangeStatus(before.status, status)) {
      return res.status(409).json({ error: `A seller can't go from ${before.status.toLowerCase()} to ${status.toLowerCase()}.` });
    }

    const data: Prisma.SellerUpdateManyMutationInput = { ...profile };
    if (status) {
      data.status = status;
      if (status === "SUSPENDED") Object.assign(data, { suspendedAt: new Date(), suspendedReason });
      if (status === "ACTIVE") Object.assign(data, { suspendedAt: null, suspendedReason: null });
    }
    try {
      // Matching on the status we read stops two admins from overwriting each other's status change.
      const { count } = await db.seller.updateMany({ where: { id, status: before.status }, data });
      if (count === 0) return res.status(409).json({ error: "Someone else just changed this seller. Reload and try again." });
    } catch (err) {
      if (uniqueConflict(err) === null) throw err;
      return res.status(409).json({ error: "Another seller already uses that web address." });
    }

    const changed = (Object.keys(profile) as (keyof typeof profile)[]).filter((k) => profile[k] !== before[k]);
    if (status === "SUSPENDED") {
      await auditAs(req, actor, "market.seller.suspended", "Seller", id, { from: before.status, to: status });
    } else if (status === "ACTIVE" && before.status === "SUSPENDED") {
      await auditAs(req, actor, "market.seller.reinstated", "Seller", id, { from: before.status, to: status });
    } else if (status) {
      await auditAs(req, actor, "market.seller.updated", "Seller", id, { fields: ["status"], from: before.status, to: status });
    }
    if (changed.length > 0) {
      await auditAs(req, actor, "market.seller.updated", "Seller", id, {
        fields: changed,
        ...(changed.includes("tier") ? { tierFrom: before.tier, tierTo: profile.tier } : {}),
        ...(changed.includes("slug") ? { slugFrom: before.slug, slugTo: profile.slug } : {}),
      });
    }
    return res.status(200).json({ seller: await db.seller.findUnique({ where: { id }, include: detail }) });
  }

  res.setHeader("Allow", "GET, PATCH");
  return res.status(405).json({ error: "Method not allowed" });
}
