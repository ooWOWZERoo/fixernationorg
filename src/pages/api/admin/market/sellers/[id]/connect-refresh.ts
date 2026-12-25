import type { NextApiRequest, NextApiResponse } from "next";
import { getClientIp } from "@/lib/audit";
import { db } from "@/lib/db";
import { checkRateLimit } from "@/lib/rate-limit";
import { auditAs, requireMarketAdmin } from "@/lib/market/admin-api";
import { refreshConnect, reportConnectProblem } from "@/lib/market/connect";
import { connectView } from "@/lib/market/onboarding";

// POST: ask Stripe for this seller's current status. Any admin. Every check is audited, failed ones too.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const rl = await checkRateLimit("mkt-admin-connect:" + actor.id, 30, 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: "You've checked a lot just now. Wait a minute and try again." });
  const id = String(req.query.id);
  const seller = await db.seller.findUnique({ where: { id } });
  if (!seller) return res.status(404).json({ error: "That seller doesn't exist." });
  if (!seller.stripeAccountId) return res.status(409).json({ error: "This seller hasn't started Stripe setup, so there's nothing to check." });
  try {
    const updated = await refreshConnect(seller, { actor: { id: actor.id, email: actor.email }, ip: getClientIp(req) });
    await auditAs(req, actor, "market.connect.refreshed", "Seller", id, { result: "ok", simulated: updated.stripeSimulated, isTest: updated.isTest });
    return res.status(200).json({ connect: connectView(updated) });
  } catch (err) {
    const p = reportConnectProblem("Admin Connect refresh", err);
    await auditAs(req, actor, "market.connect.refreshed", "Seller", id, { result: p.code, simulated: seller.stripeSimulated, isTest: seller.isTest });
    return res.status(p.status).json({ error: p.message, code: p.code });
  }
}
