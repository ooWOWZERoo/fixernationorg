import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { getClientIp, logAction } from "@/lib/audit";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { toCsv } from "@/lib/analytics/csv";
import { acquisitionTable, audienceTable, campaignsTable, engagementTable, funnelsTable, isExportable, overviewTable, pagesTable } from "@/lib/analytics/exports";
import { funnelsReport } from "@/lib/analytics/funnel-queries";
import { campaignsReport } from "@/lib/analytics/campaign-reports";
import { engagementReport } from "@/lib/analytics/engagement";
import { parseReportQuery } from "@/lib/analytics/filters";
import { loadConfig } from "@/lib/analytics/store";
import { acquisitionReport, affiliateCountsByState, audienceReport, overviewReport, pagesReport } from "@/lib/analytics/reports";

// CSV export of exactly what a report shows for the same dates and filters.
// Staff only, aggregate tables only (no visitor-level rows exist to export),
// and each export is written to the audit log.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }
  const actor = await requireStaff(req, res);
  if (!actor) return;
  const type = typeof req.query.type === "string" ? req.query.type : "";
  const table = typeof req.query.table === "string" ? req.query.table : "";
  if (!isExportable(type, table)) return res.status(400).json({ error: "Unknown export" });
  try {
    const config = await loadConfig(db);
    const now = new Date();
    const q = parseReportQuery(req.query, config.reportingTimezone, now);
    let t = null;
    if (type === "overview") t = overviewTable(table, await overviewReport(db, config, q.range, q.compareRange, q.filters, now));
    if (type === "acquisition") t = acquisitionTable(table, await acquisitionReport(db, config, q.range, q.compareRange, q.filters, now));
    if (type === "pages") t = pagesTable(table, await pagesReport(db, config, q.range, q.filters, now));
    if (type === "funnels") t = funnelsTable(table, await funnelsReport(db, config, q.range, q.compareRange, q.filters, now));
    if (type === "campaigns") t = campaignsTable(table, await campaignsReport(db, config, q.range, q.compareRange, q.filters, now));
    if (type === "engagement") t = engagementTable(table, await engagementReport(db, config, q.range, q.compareRange, now));
    if (type === "audience") {
      const affiliates = await affiliateCountsByState(db).catch(() => ({}));
      t = audienceTable(table, await audienceReport(db, config, q.range, q.compareRange, q.filters, now, affiliates));
    }
    if (!t) return res.status(404).json({ error: "There is no data to export for this period and these filters." });

    await logAction({
      actorId: actor.id, actorEmail: actor.email, action: "analytics.exported", resource: "AnalyticsReport",
      metadata: { type, table, rows: t.rows.length, range: q.range, filters: q.filters }, ip: getClientIp(req),
    });
    const name = `fixer-nation-insights-${type}-${table}-${q.range.from}-to-${q.range.to}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).send("\uFEFF" + toCsv(t.columns, t.rows));
  } catch (err) {
    console.error("[insights/export] failed:", err instanceof Error ? err.message : "unknown error");
    return res.status(500).json({ error: "The export could not be created. Please try again." });
  }
}
