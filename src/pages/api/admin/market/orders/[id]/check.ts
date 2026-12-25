import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { auditAs, requireMarketAdmin } from "@/lib/market/admin-api";
import { errorKind } from "@/lib/market/connect-errors";
import { checkOrderWithStripe } from "@/lib/market/order-check";
import { idParam } from "@/lib/market/seller-api";

// POST: ask Stripe about this order now. Records a payment we missed, and settles the fee once it's known. Any admin. Always audited.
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
  try {
    const result = await checkOrderWithStripe(id);
    await auditAs(req, actor, "market.order.checked", "MarketOrder", id, { payment: result.payment, fee: result.fee });
    return res.status(200).json(result);
  } catch (err) {
    const kind = errorKind(err);
    console.error("[market] order check failed:", id, kind);
    await auditAs(req, actor, "market.order.checked", "MarketOrder", id, { failed: kind });
    return res.status(502).json({ error: "That didn't work. Stripe may be down, or its answer doesn't match this order (" + kind + "). Try again in a few minutes." });
  }
}
