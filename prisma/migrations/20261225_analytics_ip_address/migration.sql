-- Fixer Nation Insights: optional IP address and city on a visit.
-- Both columns stay empty until a Super Admin turns on "Record IP address and
-- city" in Analytics Settings, and they are only filled for visitors who
-- allowed analytics. The hourly cleanup job erases them after
-- analytics.ipRetentionDays (default 30). Additive only.

-- AlterTable
ALTER TABLE "AnalyticsSession" ADD COLUMN "ipAddress" TEXT,
ADD COLUMN "city" TEXT;
