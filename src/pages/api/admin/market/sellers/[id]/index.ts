import type { NextApiRequest, NextApiResponse } from "next";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, badInput, requireMarketAdmin, sendRuleError, uniqueConflict } from "@/lib/market/admin-api";
import { marketAuditTx } from "@/lib/market/audit-row";
import { loadChecklist } from "@/lib/market/checklist-data";
import { MarketRuleError } from "@/lib/market/errors";
import { auditRefusals, refuseOwnShop } from "@/lib/market/party";
import { maskText } from "@/lib/market/scrub";
import { sellerProfileShape } from "@/lib/market/seller-input";
import { canChangeStatus } from "@/lib/market/seller-rules";

const patchSchema = z
  .object({
    ...sellerProfileShape,
    isTest: z.boolean(),
    status: z.enum(["ACTIVE", "SUSPENDED", "CLOSED"]),
    // The audit log keeps up to 500 characters of any text, and the whole reason has to fit.
    suspendedReason: z.string().trim().min(1, "Give a reason.").max(500),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change.")
  .refine((v) => (v.status === "SUSPENDED") === (v.suspendedReason !== undefined), "A reason is needed to suspend a seller, and only then.");

const detail = {
  owner: { select: { id: true, name: true, email: true } },
  members: { orderBy: { createdAt: "asc" }, include: { user: { select: { id: true, name: true, email: true } } } },
} satisfies Prisma.SellerInclude;

// GET: one seller with its team and setup checklist. PATCH: edit the profile, or activate, suspend, reinstate or close. Any admin,
// except for the tier: that changes when a seller is paid and what is kept back, so it takes a Super Admin who isn't part of the shop.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.query.id);

  if (req.method === "GET") {
    if (!(await requireStaff(req, res))) return;
    const seller = await db.seller.findUnique({ where: { id }, include: detail });
    if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
    const [{ steps }, entry] = await Promise.all([loadChecklist(seller), db.marketLedgerEntry.findFirst({ where: { sellerId: id }, select: { id: true } })]);
    return res.status(200).json({ seller, checklist: steps, testLocked: entry !== null });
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
      // Set once: reinstating a seller doesn't make them new again.
      if (status === "ACTIVE" && !before.activatedAt) data.activatedAt = new Date();
    }
    const changed = (Object.keys(profile) as (keyof typeof profile)[]).filter((k) => profile[k] !== before[k]);
    // Reinstating clears the reason from the seller, so the audit log is where it lives on.
    const reasonText = status === "SUSPENDED" ? suspendedReason : before.suspendedReason;
    const reason = reasonText ? maskText(reasonText) : null;
    const by = auditBy(req, actor);
    if (changed.includes("tier") && actor.adminRole !== "SUPER_ADMIN") return res.status(403).json({ error: "Only a Super Admin can change a seller's tier.", code: "super_admin_only" });
    try {
      const saved = await auditRefusals(by, () => db.$transaction(async (tx) => {
        const audit = (action: string, metadata: Record<string, unknown>) => marketAuditTx(tx, action, { ...by, resource: "Seller", resourceId: id, metadata: { ...metadata, isTest: profile.isTest ?? before.isTest } });
        if (changed.includes("tier")) await refuseOwnShop(tx, by, id, "tier");
        if (changed.includes("isTest")) {
          // Moving money in or out of the reports after the fact would change past totals. The lock
          // stops a ledger entry from being added between this check and the save.
          await tx.$queryRaw`SELECT 1 AS locked FROM "Seller" WHERE "id" = ${id} FOR UPDATE`;
          if (await tx.marketLedgerEntry.findFirst({ where: { sellerId: id }, select: { id: true } })) {
            throw new MarketRuleError("seller_has_ledger", "This seller already has money in the ledger, so the test setting can't change.");
          }
        }
        // Matching on the status we read stops two admins from overwriting each other's status change.
        const { count } = await tx.seller.updateMany({ where: { id, status: before.status }, data });
        if (count === 0) return false;
        if (status === "SUSPENDED") {
          await audit("market.seller.suspended", { from: before.status, to: status, reason });
        } else if (status === "ACTIVE" && before.status === "SUSPENDED") {
          await audit("market.seller.reinstated", { from: before.status, to: status, reason });
        } else if (status) {
          await audit("market.seller.updated", { fields: ["status"], from: before.status, to: status });
        }
        if (changed.length > 0) {
          await audit("market.seller.updated", {
            fields: changed,
            ...(changed.includes("tier") ? { tierFrom: before.tier, tierTo: profile.tier } : {}),
            ...(changed.includes("slug") ? { slugFrom: before.slug, slugTo: profile.slug } : {}),
          });
        }
        return true;
      }));
      if (!saved) return res.status(409).json({ error: "Someone else just changed this seller. Reload and try again." });
    } catch (err) {
      if (uniqueConflict(err) === null) return sendRuleError(res, err);
      return res.status(409).json({ error: "Another seller already uses that web address." });
    }
    return res.status(200).json({ seller: await db.seller.findUnique({ where: { id }, include: detail }) });
  }

  res.setHeader("Allow", "GET, PATCH");
  return res.status(405).json({ error: "Method not allowed" });
}
