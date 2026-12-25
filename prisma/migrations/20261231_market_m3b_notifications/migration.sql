-- Fixer Market M3b: emails about an order, saved together with the payment, so a crash can't lose one.
-- Additive: one new table.

-- CreateTable
CREATE TABLE "MarketNotification" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "subOrderId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketNotification_kind_ref_key" ON "MarketNotification"("kind", "ref");

-- CreateIndex
CREATE INDEX "MarketNotification_orderId_idx" ON "MarketNotification"("orderId");

-- CreateIndex
CREATE INDEX "MarketNotification_sentAt_nextAttemptAt_idx" ON "MarketNotification"("sentAt", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "MarketNotification" ADD CONSTRAINT "MarketNotification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketNotification" ADD CONSTRAINT "MarketNotification_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
