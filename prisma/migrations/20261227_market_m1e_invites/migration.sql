-- Fixer Market M1e: seller invitations and the test-seller flag.
-- Additive only. Seller gains one column with a default; no other existing table or enum is touched.

-- CreateEnum
CREATE TYPE "SellerInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED');

-- AlterTable
ALTER TABLE "Seller" ADD COLUMN "isTest" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SellerInvitation" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "tier" "SellerTier" NOT NULL DEFAULT 'NEW',
    "isTest" BOOLEAN NOT NULL DEFAULT false,
    "tokenHash" TEXT NOT NULL,
    "status" "SellerInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invitedByAdminId" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "sellerId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Seller_isTest_idx" ON "Seller"("isTest");

-- CreateIndex
CREATE UNIQUE INDEX "SellerInvitation_tokenHash_key" ON "SellerInvitation"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "SellerInvitation_sellerId_key" ON "SellerInvitation"("sellerId");

-- CreateIndex
CREATE INDEX "SellerInvitation_email_idx" ON "SellerInvitation"("email");

-- CreateIndex
CREATE INDEX "SellerInvitation_createdAt_idx" ON "SellerInvitation"("createdAt");

-- AddForeignKey
ALTER TABLE "SellerInvitation" ADD CONSTRAINT "SellerInvitation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One open invitation per email. A partial index can't be written in schema.prisma.
CREATE UNIQUE INDEX "SellerInvitation_one_open_per_email" ON "SellerInvitation"("email") WHERE "status" = 'PENDING';
