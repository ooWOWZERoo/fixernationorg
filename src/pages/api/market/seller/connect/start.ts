import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { getClientIp } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { reportConnectProblem, startConnect } from "@/lib/market/connect";
import { requireMarketApi } from "@/lib/market/gate";
import { requireSellerMember } from "@/lib/market/seller-access";

// Requiring a JSON object refuses plain cross-site form posts, on top of the same-site session cookie.
const bodySchema = z.object({}).strict();

// POST: open Stripe setup. Owner only, while the seller is a draft or active.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!(await requireMarketApi(req, res))) return;
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const ctx = await requireSellerMember(req, res, "OWNER", { statuses: ["DRAFT", "ACTIVE"] });
  if (!ctx) return;
  if (!bodySchema.safeParse(req.body).success) return res.status(400).json({ error: "That request wasn't understood." });
  const rl = await checkRateLimit("mkt-connect-start:" + ctx.userId, 10, 10 * 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: "That's a lot of tries. Wait a few minutes and try again." });
  try {
    return res.status(200).json(await startConnect(ctx.seller, { actor: { id: ctx.userId, email: ctx.email }, ip: getClientIp(req) }));
  } catch (err) {
    const p = reportConnectProblem("Connect start", err);
    return res.status(p.status).json({ error: p.message, code: p.code });
  }
}
