import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { liveCount, liveSummary, loadConfig } from "@/lib/analytics/store";

// Live visitor numbers for admins. Reads the small presence table only.
// `?compact=1` returns just the headline counts for the dashboard tile.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireStaff(req, res);
  if (!actor) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const config = await loadConfig(db);
    if (!config.enabled || !config.realtimeEnabled) {
      return res.status(200).json({ available: false, reason: config.enabled ? "realtime_off" : "collection_off" });
    }
    if (req.query.compact === "1") {
      return res.status(200).json({ available: true, ...(await liveCount(db, config)) });
    }
    return res.status(200).json({ available: true, ...(await liveSummary(db, config)) });
  } catch (err) {
    console.error("[insights/realtime] failed:", err instanceof Error ? err.message : "unknown error");
    return res.status(200).json({ available: false, reason: "error" });
  }
}
