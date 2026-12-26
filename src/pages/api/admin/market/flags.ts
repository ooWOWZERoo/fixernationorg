import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { auditBy, sendRuleError } from "@/lib/market/admin-api";
import { marketAuditTx } from "@/lib/market/audit-row";
import { buyerTermsUsable, latestBuyerTerms } from "@/lib/market/documents";
import { MarketRuleError } from "@/lib/market/errors";
import { FLAG_KEYS, clearMarketFlagCache, marketEnv } from "@/lib/market/flags";
import { environmentName, isProduction, needsLaunchGate, refuseFlagChange } from "@/lib/market/flags-core";
import { loadUnsignedItems, lockGate } from "@/lib/market/gate-signoffs";
import { loadMarketOverview } from "@/lib/market/overview";

const bodySchema = z.object({
  key: z.enum(FLAG_KEYS),
  value: z.string().max(20),
});

// GET: flag state and readiness basics (any admin).
// POST: change one flag (Super Admin only). Always audited. On production, checkout, booking and the header link need the launch gate.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const actor = await requireStaff(req, res);
    if (!actor) return;
    return res.status(200).json({ ...(await loadMarketOverview({ fresh: true })), canEdit: actor.adminRole === "SUPER_ADMIN" });
  }

  if (req.method === "POST") {
    const actor = await requireStaff(req, res, { superAdminOnly: true });
    if (!actor) return;
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "That setting is not recognised." });
    const { key, value } = parsed.data;

    const before = await loadMarketOverview({ fresh: true });
    const env = marketEnv();
    if (key === "market.checkoutEnabled" && value === "1" && isProduction(env) && !buyerTermsUsable(await latestBuyerTerms())) {
      return res.status(400).json({ error: "Checkout can't be turned on in production until final buyer terms are published. Terms marked as a draft don't count." });
    }

    // The audit row commits with the change, or neither does. The launch gate is read in the same
    // transaction and behind its lock, so a sign-off can't be withdrawn in between.
    let changed: boolean;
    try {
      changed = await db.$transaction(async (tx) => {
        let unsigned: number[] = [];
        if (needsLaunchGate(key, value, env)) {
          await lockGate(tx);
          unsigned = await loadUnsignedItems(tx, environmentName(env));
        }
        const refusal = refuseFlagChange(key, value, before.flags, env, unsigned);
        if (refusal) throw new MarketRuleError("flag_refused", refusal, 400);
        const previous = (await tx.setting.findUnique({ where: { key } }))?.value ?? null;
        if (previous === value) return false;
        await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
        await marketAuditTx(tx, "market.flag.changed", { ...auditBy(req, actor), resource: "MarketFlag", resourceId: key, metadata: { key, from: previous, to: value } });
        return true;
      });
    } catch (err) {
      return sendRuleError(res, err);
    }
    if (!changed) return res.status(200).json({ ...before, canEdit: true, changed: false });
    clearMarketFlagCache();
    return res.status(200).json({ ...(await loadMarketOverview({ fresh: true })), canEdit: true, changed: true });
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
