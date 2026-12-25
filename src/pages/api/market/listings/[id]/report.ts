import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { getClientIp } from "@/lib/audit";
import { authOptions } from "@/lib/auth";
import { sendRuleError } from "@/lib/market/admin-api";
import { requireMarketApi } from "@/lib/market/gate";
import { submitReport } from "@/lib/market/reports";
import { showTestSellers } from "@/lib/market/storefront";

// POST: report a listing. The [id] in the path is the listing's public web address (its slug), because the
// public pages never carry ids. Any signed-in person, 10 a day. The seller is never told who sent it.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketApi(req, res))) return;
  const session = await getServerSession(req, res, authOptions);
  const userId = session?.user?.id;
  if (!userId) return res.status(401).json({ error: "Please sign in to report a listing." });
  const slug = typeof req.query.id === "string" ? req.query.id : "";
  if (slug.length === 0 || slug.length > 120) return res.status(404).json({ error: "That listing isn't available." });
  try {
    const includeTestSellers = await showTestSellers(req, res);
    const done = await submitReport({ id: userId, email: session.user.email ?? null }, slug, req.body, { includeTestSellers, ip: getClientIp(req) });
    return res.status(201).json(done);
  } catch (err) {
    return sendRuleError(res, err);
  }
}
