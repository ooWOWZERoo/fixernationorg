-- Fixer Market M3d: transfers to sellers, reversals and refunds. Additive: three new tables and two enums.
-- market.payout.lastSweepAt isn't seeded. It isn't a rule: a missing row means no sweep has run yet.

-- CreateEnum
CREATE TYPE "MarketTransferStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "MarketRefundStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "MarketTransfer" (
    "id" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "usesSourceCharge" BOOLEAN NOT NULL,
    "destinationAccountId" TEXT NOT NULL,
    "status" "MarketTransferStatus" NOT NULL DEFAULT 'PENDING',
    "stripeTransferId" TEXT,
    "failure" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "reversedCents" INTEGER NOT NULL DEFAULT 0,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketTransferReversal" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "refundId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "status" "MarketTransferStatus" NOT NULL DEFAULT 'PENDING',
    "stripeReversalId" TEXT,
    "failure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketTransferReversal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketRefund" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "subOrderId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "status" "MarketRefundStatus" NOT NULL DEFAULT 'PENDING',
    "stripeRefundId" TEXT,
    "failure" TEXT,
    "reason" TEXT NOT NULL,
    "initiatedBy" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "processingWaived" BOOLEAN NOT NULL DEFAULT false,
    "waiverReason" TEXT,
    "waivedCents" INTEGER,
    "allocation" JSONB NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketRefund_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketTransfer_stripeTransferId_key" ON "MarketTransfer"("stripeTransferId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketTransfer_idempotencyKey_key" ON "MarketTransfer"("idempotencyKey");

-- CreateIndex
CREATE INDEX "MarketTransfer_subOrderId_idx" ON "MarketTransfer"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketTransfer_sellerId_idx" ON "MarketTransfer"("sellerId");

-- CreateIndex
CREATE INDEX "MarketTransfer_paymentId_idx" ON "MarketTransfer"("paymentId");

-- CreateIndex
CREATE INDEX "MarketTransfer_status_idx" ON "MarketTransfer"("status");

-- CreateIndex
CREATE UNIQUE INDEX "MarketTransferReversal_stripeReversalId_key" ON "MarketTransferReversal"("stripeReversalId");

-- CreateIndex
CREATE INDEX "MarketTransferReversal_transferId_idx" ON "MarketTransferReversal"("transferId");

-- CreateIndex
CREATE INDEX "MarketTransferReversal_refundId_idx" ON "MarketTransferReversal"("refundId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketRefund_stripeRefundId_key" ON "MarketRefund"("stripeRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketRefund_nonce_key" ON "MarketRefund"("nonce");

-- CreateIndex
CREATE INDEX "MarketRefund_orderId_idx" ON "MarketRefund"("orderId");

-- CreateIndex
CREATE INDEX "MarketRefund_paymentId_idx" ON "MarketRefund"("paymentId");

-- CreateIndex
CREATE INDEX "MarketRefund_subOrderId_idx" ON "MarketRefund"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketRefund_status_idx" ON "MarketRefund"("status");

-- CreateIndex
CREATE INDEX "MarketRefund_settledAt_idx" ON "MarketRefund"("settledAt");

-- AddForeignKey
ALTER TABLE "MarketTransfer" ADD CONSTRAINT "MarketTransfer_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketTransfer" ADD CONSTRAINT "MarketTransfer_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketTransfer" ADD CONSTRAINT "MarketTransfer_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "MarketPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketTransferReversal" ADD CONSTRAINT "MarketTransferReversal_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "MarketTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketTransferReversal" ADD CONSTRAINT "MarketTransferReversal_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "MarketRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketRefund" ADD CONSTRAINT "MarketRefund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketRefund" ADD CONSTRAINT "MarketRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "MarketPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketRefund" ADD CONSTRAINT "MarketRefund_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One refund at a time waits for Stripe on each payment, so the shares are always worked out in order.
CREATE UNIQUE INDEX "MarketRefund_one_pending_per_payment" ON "MarketRefund"("paymentId") WHERE "status" = 'PENDING';

ALTER TABLE "MarketTransfer" ADD CONSTRAINT "MarketTransfer_amounts" CHECK ("amountCents" > 0 AND "reversedCents" >= 0 AND "reversedCents" <= "amountCents");
ALTER TABLE "MarketTransfer" ADD CONSTRAINT "MarketTransfer_sent_has_id" CHECK ("status" <> 'SENT' OR "stripeTransferId" IS NOT NULL);
ALTER TABLE "MarketTransferReversal" ADD CONSTRAINT "MarketTransferReversal_amount" CHECK ("amountCents" > 0);
ALTER TABLE "MarketRefund" ADD CONSTRAINT "MarketRefund_amounts" CHECK ("amountCents" > 0 AND "shippingCents" >= 0 AND "taxCents" >= 0 AND "shippingCents" + "taxCents" <= "amountCents");
-- A waiver always says why.
ALTER TABLE "MarketRefund" ADD CONSTRAINT "MarketRefund_waiver_has_reason" CHECK (NOT "processingWaived" OR ("waiverReason" IS NOT NULL AND length(btrim("waiverReason")) > 0));
