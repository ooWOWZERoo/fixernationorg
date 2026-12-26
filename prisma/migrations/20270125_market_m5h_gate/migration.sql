-- Fixer Market M5h: ledger check history, launch drills and launch gate sign-offs. Additive: three new tables.
-- Nothing existing is changed. Earlier ledger checks stay in the audit log. They aren't copied.

-- CreateTable
CREATE TABLE "MarketReconcileRun" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "environment" TEXT NOT NULL,
    "day" TEXT,
    "from" TIMESTAMP(3) NOT NULL,
    "to" TIMESTAMP(3) NOT NULL,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "failure" TEXT,
    "incomplete" BOOLEAN NOT NULL,
    "stripeSimulated" BOOLEAN NOT NULL DEFAULT false,
    "matched" INTEGER NOT NULL DEFAULT 0,
    "varianceCount" INTEGER NOT NULL DEFAULT 0,
    "totalVarianceCents" INTEGER NOT NULL DEFAULT 0,
    "unbalancedCount" INTEGER NOT NULL DEFAULT 0,
    "unconfirmedCount" INTEGER NOT NULL DEFAULT 0,
    "testProblemCount" INTEGER NOT NULL DEFAULT 0,
    "unchecked" INTEGER NOT NULL DEFAULT 0,
    "simulatedSkipped" INTEGER NOT NULL DEFAULT 0,
    "report" JSONB,
    "alerted" BOOLEAN NOT NULL DEFAULT false,
    "alertedIncomplete" BOOLEAN NOT NULL DEFAULT false,
    "ranBy" TEXT NOT NULL,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketReconcileRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketDrillRun" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "drill" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "stripeMode" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL,
    "result" "MarketDrillResult" NOT NULL,
    "orderRef" TEXT,
    "notes" TEXT NOT NULL,
    "ranBy" TEXT NOT NULL,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketDrillRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketGateSignoff" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "item" INTEGER NOT NULL,
    "environment" TEXT NOT NULL,
    "status" "MarketGateStatus" NOT NULL,
    "evidence" TEXT NOT NULL,
    "reference" TEXT,
    "rollbackTarget" TEXT,
    "autoCheck" JSONB NOT NULL,
    "signedBy" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketGateSignoff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketReconcileRun_seq_key" ON "MarketReconcileRun"("seq");

-- CreateIndex
CREATE INDEX "MarketReconcileRun_environment_day_seq_idx" ON "MarketReconcileRun"("environment", "day", "seq");

-- CreateIndex
CREATE INDEX "MarketReconcileRun_ranAt_idx" ON "MarketReconcileRun"("ranAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketDrillRun_seq_key" ON "MarketDrillRun"("seq");

-- CreateIndex
CREATE INDEX "MarketDrillRun_environment_drill_seq_idx" ON "MarketDrillRun"("environment", "drill", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "MarketGateSignoff_seq_key" ON "MarketGateSignoff"("seq");

-- CreateIndex
CREATE INDEX "MarketGateSignoff_environment_item_seq_idx" ON "MarketGateSignoff"("environment", "item", "seq");

ALTER TABLE "MarketGateSignoff" ADD CONSTRAINT "MarketGateSignoff_item" CHECK ("item" BETWEEN 1 AND 6);

-- Sign-offs and drill results are evidence, so they can only be added.
CREATE FUNCTION "market_gate_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$;
CREATE TRIGGER "MarketGateSignoff_append_only" BEFORE UPDATE OR DELETE ON "MarketGateSignoff"
  FOR EACH ROW EXECUTE FUNCTION "market_gate_append_only"();
CREATE TRIGGER "MarketDrillRun_append_only" BEFORE UPDATE OR DELETE ON "MarketDrillRun"
  FOR EACH ROW EXECUTE FUNCTION "market_gate_append_only"();
-- TRUNCATE skips row triggers, so it needs its own.
CREATE TRIGGER "MarketGateSignoff_no_truncate" BEFORE TRUNCATE ON "MarketGateSignoff"
  FOR EACH STATEMENT EXECUTE FUNCTION "market_gate_append_only"();
CREATE TRIGGER "MarketDrillRun_no_truncate" BEFORE TRUNCATE ON "MarketDrillRun"
  FOR EACH STATEMENT EXECUTE FUNCTION "market_gate_append_only"();
