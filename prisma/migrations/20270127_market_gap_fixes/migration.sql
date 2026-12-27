-- Fixer Market: a seller's own return terms on a listing. Additive: one new enum and five nullable columns.
-- Existing listings keep nulls, which means the default return policy counts, as it does today.

-- CreateEnum
CREATE TYPE "ReturnShippingPayer" AS ENUM ('BUYER', 'SELLER');

-- AlterTable
ALTER TABLE "MarketListing" ADD COLUMN     "returnsAccepted" BOOLEAN,
ADD COLUMN     "returnWindowDays" INTEGER,
ADD COLUMN     "returnShippingPaidBy" "ReturnShippingPayer",
ADD COLUMN     "restockingFeeBps" INTEGER,
ADD COLUMN     "returnNote" TEXT;
