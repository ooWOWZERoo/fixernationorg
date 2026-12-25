import type { NextApiRequest, NextApiResponse } from "next";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { settleOnView } from "@/lib/market/order-check";
import { loadAdminOrder } from "@/lib/market/order-views";
import { idParam } from "@/lib/market/seller-api";
import { loadSimulatedGateway } from "@/lib/market/simulate-payment";

// GET: one order with its money broken down. Any admin. Opening it also picks up a fee Stripe has reported since.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  if (!(await requireStaff(req, res))) return;
  const id = idParam(req);
  if (id) await settleOnView(id);
  const order = id && (await loadAdminOrder(id));
  if (!order) return res.status(404).json({ error: "That order doesn't exist." });
  const canSimulate = order.simulated && (await loadSimulatedGateway()) !== null;
  return res.status(200).json({ order, canSimulate });
}
