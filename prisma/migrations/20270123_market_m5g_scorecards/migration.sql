-- Fixer Market M5g: seller scorecards and the warning before an overdue order is canceled. Additive: two new tables.
-- Nothing existing is changed. A scorecard row is a cache of numbers worked out from orders, cases and disputes, which
-- stay the truth, so recomputing a period replaces its row.

-- CreateTable
CREATE TABLE "MarketSellerScorecard" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "ordersCounted" INTEGER NOT NULL,
    "simulatedOnly" BOOLEAN NOT NULL DEFAULT false,
    "metrics" JSONB NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketSellerScorecard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOverdueWarning" (
    "id" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "warnedAt" TIMESTAMP(3) NOT NULL,
    "cancelAfter" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketOverdueWarning_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketSellerScorecard_sellerId_periodStart_periodEnd_key" ON "MarketSellerScorecard"("sellerId", "periodStart", "periodEnd");

-- CreateIndex
CREATE INDEX "MarketSellerScorecard_periodEnd_idx" ON "MarketSellerScorecard"("periodEnd");

-- CreateIndex
CREATE UNIQUE INDEX "MarketOverdueWarning_subOrderId_key" ON "MarketOverdueWarning"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketOverdueWarning_cancelAfter_idx" ON "MarketOverdueWarning"("cancelAfter");

-- AddForeignKey
ALTER TABLE "MarketSellerScorecard" ADD CONSTRAINT "MarketSellerScorecard_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketOverdueWarning" ADD CONSTRAINT "MarketOverdueWarning_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
