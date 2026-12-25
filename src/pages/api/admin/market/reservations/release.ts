import type { NextApiRequest, NextApiResponse } from "next";
import { auditAs, auditBy, requireMarketAdmin } from "@/lib/market/admin-api";
import { getGateway } from "@/lib/market/gateway";
import { releaseExpiredReservations } from "@/lib/market/reservations";

// POST: give back stock from overdue checkouts (any admin). Works with the marketplace off. Always audited.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const report = await releaseExpiredReservations({ loadGateway: getGateway, by: auditBy(req, actor), limit: 25 });
  await auditAs(req, actor, "market.reservations.swept", "MarketOrder", "overdue", {
    checked: report.checked, released: report.released, paid: report.paid, left: report.left,
  });
  return res.status(200).json(report);
}
