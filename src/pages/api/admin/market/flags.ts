import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { db } from "@/lib/db";
import { getClientIp } from "@/lib/audit";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { marketAudit } from "@/lib/market/audit";
import { FLAG_KEYS, clearMarketFlagCache, marketEnv } from "@/lib/market/flags";
import { refuseFlagChange } from "@/lib/market/flags-core";
import { loadMarketOverview } from "@/lib/market/overview";

const bodySchema = z.object({
  key: z.enum(FLAG_KEYS),
  value: z.string().max(20),
});

// GET: flag state and readiness basics (any admin).
// POST: change one flag (Super Admin only). Always audited.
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
    const refusal = refuseFlagChange(key, value, before.flags, marketEnv());
    if (refusal) return res.status(400).json({ error: refusal });

    const previous = (await db.setting.findUnique({ where: { key } }))?.value ?? null;
    if (previous === value) return res.status(200).json({ ...before, canEdit: true, changed: false });

    await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    clearMarketFlagCache();
    await marketAudit("market.flag.changed", {
      actor: { id: actor.id, email: actor.email },
      resource: "MarketFlag",
      resourceId: key,
      metadata: { key, from: previous, to: value },
      ip: getClientIp(req),
    });
    return res.status(200).json({ ...(await loadMarketOverview({ fresh: true })), canEdit: true, changed: true });
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
}
