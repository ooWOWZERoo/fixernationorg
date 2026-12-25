import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { auditAs, requireMarketAdmin } from "@/lib/market/admin-api";
import { sendPendingMarketNotifications } from "@/lib/market/order-notify";
import { idParam } from "@/lib/market/seller-api";

// POST: send this order's emails that haven't gone out. One that was sent is never sent again. Any admin. Always audited.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = idParam(req);
  if (!id || !(await db.marketOrder.findUnique({ where: { id }, select: { id: true } }))) return res.status(404).json({ error: "That order doesn't exist." });
  const report = await sendPendingMarketNotifications({ orderId: id, retry: true });
  await auditAs(req, actor, "market.order.notifications_retried", "MarketOrder", id, { ...report });
  return res.status(200).json(report);
}
