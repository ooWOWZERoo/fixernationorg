import type { NextApiRequest, NextApiResponse } from "next";
import { requireMarketAdmin } from "@/lib/market/admin-api";
import { loadGate } from "@/lib/market/launch-gate";

// GET: the six launch gate items on this site, what the system found for each, and the sign-offs. Any admin.
// For a Super Admin on production it also asks Stripe whether Connect and Tax are on (read-only).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireMarketAdmin(req, res);
  if (!actor) return;
  return res.status(200).json(await loadGate({ probe: actor.adminRole === "SUPER_ADMIN" }));
}
