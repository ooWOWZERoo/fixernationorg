import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { CHARGEBACK_VIEWS, loadAdminChargebacks } from "@/lib/market/chargeback-views";

// GET: bank disputes and the fraud warnings nobody has looked at. Any admin. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  return res.status(200).json(await loadAdminChargebacks({ view: CHARGEBACK_VIEWS.find((v) => v === req.query.view) ?? "waiting", page, viewerId: actor.id }));
}
