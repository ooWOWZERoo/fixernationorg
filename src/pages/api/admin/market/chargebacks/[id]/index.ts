import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { loadAdminChargeback } from "@/lib/market/chargeback-views";
import { idParam } from "@/lib/market/seller-api";
import { loadSimulatedGateway } from "@/lib/market/simulate-payment";

// GET: one bank dispute with its evidence and money. Any admin. Works with the marketplace off.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  const id = idParam(req);
  const chargeback = id && (await loadAdminChargeback(id, { id: actor.id }, { canSimulate: (await loadSimulatedGateway()) !== null }));
  if (!chargeback) return res.status(404).json({ error: "That dispute doesn't exist." });
  return res.status(200).json({ chargeback });
}
