-- Fixer Market M1d: append-only ledger and Stripe event log.
-- Additive only. No existing table or enum is altered.

-- CreateEnum
CREATE TYPE "LedgerAccount" AS ENUM ('PLATFORM_CASH', 'SELLER_PAYABLE', 'PLATFORM_REVENUE', 'COMMISSION_PAYABLE', 'TAX_PAYABLE', 'PROCESSING_EXPENSE', 'DISCOUNT_EXPENSE', 'REFUND_CLEARING', 'PAYOUT_CLEARING');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('ORDER_PAYMENT', 'PROCESSING_FEE', 'COMMISSION_ACCRUAL', 'COMMISSION_REVERSAL', 'TRANSFER', 'TRANSFER_REVERSAL', 'REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "StripeEventStatus" AS ENUM ('PROCESSING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "MarketLedgerEntry" (
    "id" TEXT NOT NULL,
    "journalId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "account" "LedgerAccount" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "sellerId" TEXT,
    "affiliateId" TEXT,
    "orderId" TEXT,
    "subOrderId" TEXT,
    "lineId" TEXT,
    "type" "LedgerEntryType" NOT NULL,
    "stripeRef" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "memo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StripeEventLog" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" "StripeEventStatus" NOT NULL DEFAULT 'PROCESSING',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "error" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StripeEventLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketLedgerEntry_idempotencyKey_key" ON "MarketLedgerEntry"("idempotencyKey");
CREATE INDEX "MarketLedgerEntry_journalId_idx" ON "MarketLedgerEntry"("journalId");
CREATE INDEX "MarketLedgerEntry_sellerId_createdAt_idx" ON "MarketLedgerEntry"("sellerId", "createdAt");
CREATE INDEX "MarketLedgerEntry_orderId_idx" ON "MarketLedgerEntry"("orderId");
CREATE INDEX "MarketLedgerEntry_account_createdAt_idx" ON "MarketLedgerEntry"("account", "createdAt");
CREATE INDEX "MarketLedgerEntry_lineId_idx" ON "MarketLedgerEntry"("lineId");
CREATE INDEX "MarketLedgerEntry_stripeRef_idx" ON "MarketLedgerEntry"("stripeRef");
CREATE INDEX "StripeEventLog_status_claimedAt_idx" ON "StripeEventLog"("status", "claimedAt");

-- AddForeignKey
ALTER TABLE "MarketLedgerEntry" ADD CONSTRAINT "MarketLedgerEntry_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketLedgerEntry" ADD CONSTRAINT "MarketLedgerEntry_affiliateId_fkey" FOREIGN KEY ("affiliateId") REFERENCES "AffiliateAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The ledger is append-only. A correction is a new, compensating journal.
CREATE FUNCTION "market_ledger_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MarketLedgerEntry is append-only: % is not allowed', TG_OP;
END;
$$;
CREATE TRIGGER "MarketLedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "MarketLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION "market_ledger_append_only"();
-- TRUNCATE skips row triggers, so it needs its own.
CREATE TRIGGER "MarketLedgerEntry_no_truncate" BEFORE TRUNCATE ON "MarketLedgerEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION "market_ledger_append_only"();
