-- Fixer Market M2c: who took a listing off the shop.
-- Additive only. One new enum and three nullable columns on MarketListing; nothing is rewritten.
-- Rows that are already UNPUBLISHED keep NULL here and are treated as taken down by the seller.

-- CreateEnum
CREATE TYPE "ListingUnpublishedBy" AS ENUM ('SELLER', 'ADMIN');

-- AlterTable
ALTER TABLE "MarketListing" ADD COLUMN "unpublishedBy" "ListingUnpublishedBy",
ADD COLUMN "unpublishedAt" TIMESTAMP(3),
ADD COLUMN "unpublishReason" TEXT;
