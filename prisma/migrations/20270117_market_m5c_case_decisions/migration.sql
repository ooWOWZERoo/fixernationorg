-- Fixer Market M5c: what admins decide about buyer cases. Additive: one new table. Nothing existing is changed.

-- CreateTable
CREATE TABLE "MarketCaseDecision" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "outcome" "MarketCaseOutcome" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "returnOverrideReason" TEXT,
    "recommendedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundNonce" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedRefundCents" INTEGER,
    "approvedPlatformCents" INTEGER,
    "shortfallPayer" TEXT,
    "waiverReason" TEXT,
    "executedAt" TIMESTAMP(3),
    "failure" TEXT,

    CONSTRAINT "MarketCaseDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketCaseDecision_refundNonce_key" ON "MarketCaseDecision"("refundNonce");

-- CreateIndex
CREATE UNIQUE INDEX "MarketCaseDecision_caseId_seq_key" ON "MarketCaseDecision"("caseId", "seq");

-- AddForeignKey
ALTER TABLE "MarketCaseDecision" ADD CONSTRAINT "MarketCaseDecision_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "MarketCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketCaseDecision" ADD CONSTRAINT "MarketCaseDecision_amounts"
    CHECK ("seq" > 0 AND "amountCents" >= 0 AND ("amountCents" > 0) = ("outcome" IN ('REFUND_FULL', 'REFUND_PARTIAL'))
      AND ("approvedRefundCents" IS NULL OR "approvedRefundCents" >= "amountCents") AND ("approvedPlatformCents" IS NULL OR "approvedPlatformCents" >= 0));

ALTER TABLE "MarketCaseDecision" ADD CONSTRAINT "MarketCaseDecision_approval"
    CHECK (("approvedAt" IS NULL) = ("approvedBy" IS NULL) AND ("approvedAt" IS NULL) = ("approvedRefundCents" IS NULL) AND ("approvedAt" IS NULL) = ("approvedPlatformCents" IS NULL)
      AND ("approvedAt" IS NOT NULL OR ("executedAt" IS NULL AND "failure" IS NULL AND "shortfallPayer" IS NULL AND "waiverReason" IS NULL)));

-- What was recommended never changes. The approval, the end and the failure are each written once.
CREATE FUNCTION "market_case_decision_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'MarketCaseDecision rows are kept: % is not allowed', TG_OP;
  END IF;
  IF ROW(NEW."id", NEW."caseId", NEW."seq", NEW."outcome", NEW."amountCents", NEW."reason", NEW."returnOverrideReason", NEW."recommendedBy", NEW."createdAt", NEW."refundNonce")
     IS DISTINCT FROM ROW(OLD."id", OLD."caseId", OLD."seq", OLD."outcome", OLD."amountCents", OLD."reason", OLD."returnOverrideReason", OLD."recommendedBy", OLD."createdAt", OLD."refundNonce") THEN
    RAISE EXCEPTION 'MarketCaseDecision: a recommendation can''t be changed';
  END IF;
  IF OLD."approvedAt" IS NOT NULL
     AND ROW(NEW."approvedBy", NEW."approvedAt", NEW."approvedRefundCents", NEW."approvedPlatformCents", NEW."shortfallPayer", NEW."waiverReason")
     IS DISTINCT FROM ROW(OLD."approvedBy", OLD."approvedAt", OLD."approvedRefundCents", OLD."approvedPlatformCents", OLD."shortfallPayer", OLD."waiverReason") THEN
    RAISE EXCEPTION 'MarketCaseDecision: an approval can''t be changed';
  END IF;
  IF (OLD."executedAt" IS NOT NULL AND NEW."executedAt" IS DISTINCT FROM OLD."executedAt") OR (OLD."failure" IS NOT NULL AND NEW."failure" IS DISTINCT FROM OLD."failure") THEN
    RAISE EXCEPTION 'MarketCaseDecision: what happened can''t be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MarketCaseDecision_guard" BEFORE UPDATE OR DELETE ON "MarketCaseDecision"
  FOR EACH ROW EXECUTE FUNCTION "market_case_decision_guard"();
-- TRUNCATE skips row triggers, so it needs its own.
CREATE TRIGGER "MarketCaseDecision_no_truncate" BEFORE TRUNCATE ON "MarketCaseDecision"
  FOR EACH STATEMENT EXECUTE FUNCTION "market_case_decision_guard"();
