import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { logAction, getClientIp } from "@/lib/audit";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { LIMITS, SUPER_ADMIN_ONLY_KEYS, parseConfig, type AnalyticsConfig } from "@/lib/analytics/config";
import { health, loadConfig, saveConfig, clearConfigCache } from "@/lib/analytics/store";

const KEYS = Object.keys(parseConfig({})) as (keyof AnalyticsConfig)[];

// GET: settings and the health panel (any staff).
// PUT: change settings. Settings that affect what is collected or kept are
// Super Admin only. Every change is written to the audit log.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const actor = await requireStaff(req, res);
    if (!actor) return;
    clearConfigCache();
    const config = await loadConfig(db);
    const report = await health(db, config).catch(() => null);
    return res.status(200).json({
      config,
      limits: LIMITS,
      superAdminOnly: SUPER_ADMIN_ONLY_KEYS,
      canEditSensitive: actor.adminRole === "SUPER_ADMIN",
      health: report,
    });
  }

  if (req.method === "PUT") {
    const actor = await requireStaff(req, res);
    if (!actor) return;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;

    clearConfigCache();
    const current = await loadConfig(db);
    const incoming: Record<string, unknown> = { ...current };
    for (const k of KEYS) if (k in body) incoming[k] = body[k];
    const next = parseConfig(incoming);

    const changed = KEYS.filter((k) => next[k] !== current[k]);
    if (changed.length === 0) return res.status(200).json({ config: current, changed: [] });

    const sensitive = changed.filter((k) => SUPER_ADMIN_ONLY_KEYS.includes(k));
    if (sensitive.length > 0 && actor.adminRole !== "SUPER_ADMIN") {
      return res.status(403).json({ error: "Only a Super Admin can change: " + sensitive.join(", ") });
    }

    await saveConfig(db, Object.fromEntries(changed.map((k) => [k, String(next[k])])));
    await logAction({
      actorId: actor.id,
      actorEmail: actor.email,
      action: "analytics.settings_changed",
      resource: "AnalyticsSettings",
      metadata: { changes: Object.fromEntries(changed.map((k) => [k, { from: current[k], to: next[k] }])) },
      ip: getClientIp(req),
    });
    return res.status(200).json({ config: next, changed });
  }

  res.setHeader("Allow", "GET, PUT");
  return res.status(405).json({ error: "Method not allowed" });
}
