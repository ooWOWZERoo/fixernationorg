-- Fixer Market M5a-2: seller reserves. Additive: one table and one nullable column.
-- No backfill: payout holds have been rows of their own since M3a, so there's no old flag to copy.
-- Terms saved before this have no reserveReleaseDays, and that means no reserve.

-- AlterTable
ALTER TABLE "CommercialTerms" ADD COLUMN "reserveReleaseDays" INTEGER;

-- CreateTable
CREATE TABLE "MarketSellerReserve" (
    "id" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "heldCents" INTEGER NOT NULL,
    "consumedCents" INTEGER NOT NULL DEFAULT 0,
    "releasedCents" INTEGER NOT NULL DEFAULT 0,
    "releaseAt" TIMESTAMP(3) NOT NULL,
    "status" "ReserveStatus" NOT NULL DEFAULT 'HELD',
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketSellerReserve_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketSellerReserve_subOrderId_key" ON "MarketSellerReserve"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketSellerReserve_sellerId_idx" ON "MarketSellerReserve"("sellerId");

-- CreateIndex
CREATE INDEX "MarketSellerReserve_status_releaseAt_idx" ON "MarketSellerReserve"("status", "releaseAt");

-- AddForeignKey
ALTER TABLE "MarketSellerReserve" ADD CONSTRAINT "MarketSellerReserve_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSellerReserve" ADD CONSTRAINT "MarketSellerReserve_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A reserve can't give out more than was put in it, and it's open exactly as long as something is left.
ALTER TABLE "MarketSellerReserve" ADD CONSTRAINT "MarketSellerReserve_amounts" CHECK ("heldCents" > 0 AND "consumedCents" >= 0 AND "releasedCents" >= 0 AND "consumedCents" + "releasedCents" <= "heldCents");
ALTER TABLE "MarketSellerReserve" ADD CONSTRAINT "MarketSellerReserve_open_while_left" CHECK (("status" = 'HELD') = ("consumedCents" + "releasedCents" < "heldCents"));
