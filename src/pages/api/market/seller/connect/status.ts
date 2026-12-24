import type { NextApiRequest, NextApiResponse } from "next";
import { getClientIp } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { refreshConnect, reportConnectProblem } from "@/lib/market/connect";
import { requireMarketApi } from "@/lib/market/gate";
import { connectView } from "@/lib/market/onboarding";
import { requireSellerMember } from "@/lib/market/seller-access";

// GET: ask Stripe where setup stands and store the answer. Anyone on the team.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireMarketApi(req, res))) return;
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const ctx = await requireSellerMember(req, res, "STAFF", { statuses: ["DRAFT", "ACTIVE"] });
  if (!ctx) return;
  const rl = await checkRateLimit("mkt-connect-status:" + ctx.userId, 20, 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: "You've checked a lot just now. Wait a minute and try again." });
  try {
    const seller = await refreshConnect(ctx.seller, { actor: { id: ctx.userId, email: ctx.email }, ip: getClientIp(req) });
    return res.status(200).json({ connect: connectView(seller) });
  } catch (err) {
    const p = reportConnectProblem("Connect status", err);
    return res.status(p.status).json({ error: p.message, code: p.code });
  }
}
