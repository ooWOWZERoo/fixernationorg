import type { NextApiRequest, NextApiResponse } from "next";
import { db } from "@/lib/db";
import { requireStaff } from "@/lib/analytics/admin-auth";
import { parseReportQuery } from "@/lib/analytics/filters";
import { loadConfig } from "@/lib/analytics/store";
import { funnelsReport } from "@/lib/analytics/funnel-queries";
import { campaignsReport } from "@/lib/analytics/campaign-reports";
import { engagementReport } from "@/lib/analytics/engagement";
import { growthReport } from "@/lib/analytics/growth-report";
import { acquisitionReport, affiliateCountsByState, audienceReport, overviewReport, pagesReport } from "@/lib/analytics/reports";

// One read-only endpoint for every Insights report. Staff only (the /api/admin
// gate plus a check here). The date range, comparison and filters all arrive in
// the query string, and anything unrecognized is ignored rather than trusted.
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
    const now = new Date();
    const q = parseReportQuery(req.query, config.reportingTimezone, now);
    const type = typeof req.query.type === "string" ? req.query.type : "";
    const meta = { preset: q.preset, range: q.range, compare: q.compare, compareRange: q.compareRange, filters: q.filters, timezone: config.reportingTimezone };

    if (type === "overview") return res.status(200).json({ meta, report: await overviewReport(db, config, q.range, q.compareRange, q.filters, now) });
    if (type === "acquisition") return res.status(200).json({ meta, report: await acquisitionReport(db, config, q.range, q.compareRange, q.filters, now) });
    if (type === "pages") return res.status(200).json({ meta, report: await pagesReport(db, config, q.range, q.filters, now) });
    if (type === "funnels") return res.status(200).json({ meta, report: await funnelsReport(db, config, q.range, q.compareRange, q.filters, now) });
    if (type === "campaigns") return res.status(200).json({ meta, report: await campaignsReport(db, config, q.range, q.compareRange, q.filters, now) });
    if (type === "engagement") return res.status(200).json({ meta, report: await engagementReport(db, config, q.range, q.compareRange, now) });
    if (type === "growth") return res.status(200).json({ meta, report: await growthReport(db, config, q.range, q.compareRange, now) });
    if (type === "audience") {
      const affiliates = await affiliateCountsByState(db).catch(() => ({}));
      return res.status(200).json({ meta, report: await audienceReport(db, config, q.range, q.compareRange, q.filters, now, affiliates) });
    }
    return res.status(400).json({ error: "Unknown report" });
  } catch (err) {
    console.error("[insights/report] failed:", err instanceof Error ? err.message : "unknown error");
    return res.status(500).json({ error: "This report could not be loaded. Please try again." });
  }
}
