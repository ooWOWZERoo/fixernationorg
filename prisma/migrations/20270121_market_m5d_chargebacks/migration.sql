-- Fixer Market M5d: chargebacks. Additive: three new tables, and one nullable column on transfer reversals.

-- AlterTable
ALTER TABLE "MarketTransferReversal" ADD COLUMN     "chargebackId" TEXT;

-- CreateTable
CREATE TABLE "MarketChargeback" (
    "id" TEXT NOT NULL,
    "stripeDisputeId" TEXT NOT NULL,
    "stripeChargeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "bookingId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "stripeStatus" TEXT NOT NULL,
    "isInquiry" BOOLEAN NOT NULL,
    "refundable" BOOLEAN NOT NULL,
    "evidenceDueAt" TIMESTAMP(3),
    "sellerDueAt" TIMESTAMP(3),
    "evidenceDraft" JSONB,
    "evidenceSubmittedAt" TIMESTAMP(3),
    "submittedBy" TEXT,
    "decision" "MarketChargebackDecision",
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "withdrawnCents" INTEGER NOT NULL DEFAULT 0,
    "reinstatedCents" INTEGER NOT NULL DEFAULT 0,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "attention" TEXT,
    "lostAt" TIMESTAMP(3),
    "recoveredAt" TIMESTAMP(3),
    "lateWinAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "bufferAlertedAt" TIMESTAMP(3),
    "dueAlertedAt" TIMESTAMP(3),
    "policySnapshot" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketChargeback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketChargebackAllocation" (
    "id" TEXT NOT NULL,
    "chargebackId" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "sellerShareCents" INTEGER NOT NULL,
    "setBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketChargebackAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketFraudWarning" (
    "id" TEXT NOT NULL,
    "stripeChargeId" TEXT NOT NULL,
    "orderId" TEXT,
    "fraudType" TEXT NOT NULL,
    "actionable" BOOLEAN NOT NULL,
    "handledAt" TIMESTAMP(3),
    "handledBy" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketFraudWarning_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketChargeback_stripeDisputeId_key" ON "MarketChargeback"("stripeDisputeId");

-- CreateIndex
CREATE INDEX "MarketChargeback_stripeStatus_evidenceDueAt_idx" ON "MarketChargeback"("stripeStatus", "evidenceDueAt");

-- CreateIndex
CREATE INDEX "MarketChargeback_orderId_idx" ON "MarketChargeback"("orderId");

-- CreateIndex
CREATE INDEX "MarketChargebackAllocation_subOrderId_idx" ON "MarketChargebackAllocation"("subOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketChargebackAllocation_chargebackId_subOrderId_key" ON "MarketChargebackAllocation"("chargebackId", "subOrderId");

-- CreateIndex
CREATE INDEX "MarketFraudWarning_orderId_idx" ON "MarketFraudWarning"("orderId");

-- CreateIndex
CREATE INDEX "MarketFraudWarning_handledAt_idx" ON "MarketFraudWarning"("handledAt");

-- CreateIndex
CREATE INDEX "MarketTransferReversal_chargebackId_idx" ON "MarketTransferReversal"("chargebackId");

-- AddForeignKey
ALTER TABLE "MarketTransferReversal" ADD CONSTRAINT "MarketTransferReversal_chargebackId_fkey" FOREIGN KEY ("chargebackId") REFERENCES "MarketChargeback"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketChargeback" ADD CONSTRAINT "MarketChargeback_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketChargeback" ADD CONSTRAINT "MarketChargeback_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketChargebackAllocation" ADD CONSTRAINT "MarketChargebackAllocation_chargebackId_fkey" FOREIGN KEY ("chargebackId") REFERENCES "MarketChargeback"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketChargebackAllocation" ADD CONSTRAINT "MarketChargebackAllocation_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketFraudWarning" ADD CONSTRAINT "MarketFraudWarning_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketTransferReversal" ADD CONSTRAINT "MarketTransferReversal_one_cause" CHECK ("refundId" IS NULL OR "chargebackId" IS NULL);
ALTER TABLE "MarketChargeback" ADD CONSTRAINT "MarketChargeback_amounts" CHECK ("amountCents" >= 0 AND "withdrawnCents" >= 0 AND "reinstatedCents" >= 0);
ALTER TABLE "MarketChargeback" ADD CONSTRAINT "MarketChargeback_decided" CHECK (("decision" IS NULL) = ("decidedAt" IS NULL) AND ("decision" IS NULL) = ("decidedBy" IS NULL));
-- A win can only be late, and money can only have been taken back, after a loss was recorded.
ALTER TABLE "MarketChargeback" ADD CONSTRAINT "MarketChargeback_after_loss" CHECK ("lostAt" IS NOT NULL OR ("lateWinAt" IS NULL AND "recoveredAt" IS NULL));
ALTER TABLE "MarketChargebackAllocation" ADD CONSTRAINT "MarketChargebackAllocation_amounts" CHECK ("amountCents" >= 0 AND "sellerShareCents" >= 0 AND "sellerShareCents" <= "amountCents");
