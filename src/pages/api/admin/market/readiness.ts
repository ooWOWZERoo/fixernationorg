import type { NextApiRequest, NextApiResponse } from "next";
import { getClientIp } from "@/lib/audit";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { marketAudit } from "@/lib/market/audit";
import { runReadinessProbes } from "@/lib/market/readiness";

// POST: run the read-only Stripe checks (Super Admin only). Returns states, never secrets.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireStaff(req, res, { superAdminOnly: true });
  if (!actor) return;
  const result = await runReadinessProbes();
  await marketAudit("market.readiness.checked", {
    actor: { id: actor.id, email: actor.email },
    resource: "MarketReadiness",
    metadata: { connect: result.connect, tax: result.tax },
    ip: getClientIp(req),
  });
  return res.status(200).json(result);
}
