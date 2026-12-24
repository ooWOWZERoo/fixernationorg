import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { loadConfig, recentVisits } from "@/lib/analytics/store";

// The newest visits with the IP address and city where one was recorded.
// Super Admin only, and every view is written to the audit log (the log keeps
// how many rows were shown, never the addresses themselves).
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireStaff(req, res, { superAdminOnly: true });
  if (!actor) return;
  try {
    const config = await loadConfig(db);
    const rows = await recentVisits(db, 100);
    await logAction({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "analytics.visits_viewed",
      resource: "AnalyticsSession",
      metadata: { rows: rows.length, ipRecording: config.collectIpAddress },
      ip: getClientIp(req),
    });
    return res.status(200).json({ ipRecording: config.collectIpAddress, ipRetentionDays: config.ipRetentionDays, rows });
  } catch (err) {
    console.error("[insights/visits] failed:", err instanceof Error ? err.message : "unknown error");
    return res.status(200).json({ ipRecording: false, ipRetentionDays: 0, rows: [], error: true });
  }
}
