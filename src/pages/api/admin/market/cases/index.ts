import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { CASE_VIEWS, DEADLINES, loadAdminCases } from "@/lib/market/case-admin-views";
import { MarketCaseStatus } from "@prisma/client";

const pick = <T extends string>(options: readonly T[], v: unknown): T | null => options.find((o) => o === v) ?? null;

// GET: buyer cases, by status and deadline. Any admin. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireMarketAdmin(req, res))) return;
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  return res.status(200).json(await loadAdminCases({ view: pick(CASE_VIEWS, req.query.view) ?? "waiting", status: pick(Object.values(MarketCaseStatus), req.query.status), deadline: pick(DEADLINES, req.query.deadline), page }));
}
