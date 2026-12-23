-- Fixer Nation Insights, Phase 2: one summary row per reporting day.
-- Raw visit records are kept about 13 months and detailed events 90 days. This
-- table keeps the daily totals for about 25 months, so last-year comparisons
-- still work after the visits behind them have been deleted. Additive only.

-- CreateTable
CREATE TABLE "AnalyticsDailySummary" (
    "date" DATE NOT NULL,
    "timezone" TEXT NOT NULL,
    "sessions" INTEGER NOT NULL DEFAULT 0,
    "visitors" INTEGER NOT NULL DEFAULT 0,
    "newVisitors" INTEGER NOT NULL DEFAULT 0,
    "returningVisitors" INTEGER NOT NULL DEFAULT 0,
    "pageViews" INTEGER NOT NULL DEFAULT 0,
    "engagedSessions" INTEGER NOT NULL DEFAULT 0,
    "engagedMs" BIGINT NOT NULL DEFAULT 0,
    "durationMs" BIGINT NOT NULL DEFAULT 0,
    "signedInSessions" INTEGER NOT NULL DEFAULT 0,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsDailySummary_pkey" PRIMARY KEY ("date")
);
