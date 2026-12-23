import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { loadConfig } from "@/lib/analytics/store";

// What the browser tracker needs to know, and nothing else. Cached briefly at
// the edge so it costs almost nothing.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  try {
    const c = await loadConfig(db);
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60, stale-while-revalidate=300");
    return res.status(200).json({
      enabled: c.enabled,
      heartbeatSeconds: c.enabled && c.realtimeEnabled ? c.heartbeatSeconds : 0,
    });
  } catch {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ enabled: false, heartbeatSeconds: 0 });
  }
}
