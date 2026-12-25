-- Fixer Market M5f: listing reports and seller credential badges. Additive: two enums for reports, two for credentials,
-- two new tables and one new nullable column on MarketCategory. Nothing existing is changed.
-- The full license or policy number is never stored: referenceLast4 holds the last four characters only.

-- CreateEnum
CREATE TYPE "MarketReportReason" AS ENUM ('PROHIBITED', 'COUNTERFEIT', 'UNSAFE', 'MISLEADING', 'IP_CLAIM', 'OTHER');

-- CreateEnum
CREATE TYPE "MarketReportStatus" AS ENUM ('OPEN', 'ACTIONED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "MarketCredentialKind" AS ENUM ('LICENSE', 'INSURANCE');

-- CreateEnum
CREATE TYPE "MarketCredentialStatus" AS ENUM ('SUBMITTED', 'VERIFIED', 'REJECTED', 'EXPIRED', 'REVOKED');

-- AlterTable
ALTER TABLE "MarketCategory" ADD COLUMN "requiresCredential" JSONB;

-- CreateTable
CREATE TABLE "MarketListingReport" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "reporterUserId" TEXT,
    "reason" "MarketReportReason" NOT NULL,
    "details" TEXT NOT NULL DEFAULT '',
    "status" "MarketReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketListingReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketSellerCredential" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "kind" "MarketCredentialKind" NOT NULL,
    "status" "MarketCredentialStatus" NOT NULL DEFAULT 'SUBMITTED',
    "issuer" TEXT NOT NULL,
    "referenceLast4" TEXT,
    "jurisdiction" TEXT,
    "expiresAt" TIMESTAMP(3),
    "checkedSource" TEXT,
    "checkedNote" TEXT,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "submittedBy" TEXT NOT NULL,
    "expiryWarned30At" TIMESTAMP(3),
    "expiryWarned7At" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketSellerCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketListingReport_listingId_status_idx" ON "MarketListingReport"("listingId", "status");

-- CreateIndex
CREATE INDEX "MarketListingReport_status_reason_idx" ON "MarketListingReport"("status", "reason");

-- CreateIndex
CREATE INDEX "MarketListingReport_reporterUserId_createdAt_idx" ON "MarketListingReport"("reporterUserId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketSellerCredential_sellerId_kind_status_idx" ON "MarketSellerCredential"("sellerId", "kind", "status");

-- CreateIndex
CREATE INDEX "MarketSellerCredential_status_expiresAt_idx" ON "MarketSellerCredential"("status", "expiresAt");

-- One open report per person and listing. A partial index can't be written in schema.prisma.
CREATE UNIQUE INDEX "MarketListingReport_one_open_per_user" ON "MarketListingReport"("listingId", "reporterUserId") WHERE "status" = 'OPEN';

-- One request waiting for a check per seller, kind and state, so a seller can't flood the queue.
CREATE UNIQUE INDEX "MarketSellerCredential_one_submitted" ON "MarketSellerCredential"("sellerId", "kind", COALESCE("jurisdiction", '')) WHERE "status" = 'SUBMITTED';

-- A badge can't be VERIFIED without who checked it, when, where and what they saw, and an expiry day.
-- The reference is the last four characters at most, so a full number can't be saved by mistake.
ALTER TABLE "MarketSellerCredential" ADD CONSTRAINT "MarketSellerCredential_verified_needs_check"
    CHECK ("status" <> 'VERIFIED' OR ("verifiedAt" IS NOT NULL AND "expiresAt" IS NOT NULL AND "checkedSource" IS NOT NULL AND "checkedNote" IS NOT NULL));
ALTER TABLE "MarketSellerCredential" ADD CONSTRAINT "MarketSellerCredential_reference_last4"
    CHECK ("referenceLast4" IS NULL OR char_length("referenceLast4") <= 4);

-- AddForeignKey
ALTER TABLE "MarketListingReport" ADD CONSTRAINT "MarketListingReport_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListingReport" ADD CONSTRAINT "MarketListingReport_reporterUserId_fkey" FOREIGN KEY ("reporterUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSellerCredential" ADD CONSTRAINT "MarketSellerCredential_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
