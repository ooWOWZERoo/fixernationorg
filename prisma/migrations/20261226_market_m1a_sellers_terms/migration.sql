-- Fixer Market M1a: sellers, team members, versioned documents and commercial terms.
-- Additive only. No existing table or enum is altered.

-- CreateEnum
CREATE TYPE "SellerStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "SellerTier" AS ENUM ('NEW', 'TRUSTED', 'TOP');

-- CreateEnum
CREATE TYPE "SellerMemberRole" AS ENUM ('OWNER', 'MANAGER', 'STAFF');

-- CreateEnum
CREATE TYPE "MarketDocKind" AS ENUM ('SELLER_AGREEMENT', 'BUYER_TERMS');

-- CreateEnum
CREATE TYPE "MarketDocStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateEnum
CREATE TYPE "TermsScope" AS ENUM ('GLOBAL', 'CATEGORY', 'TIER', 'SELLER', 'PRODUCT');

-- CreateEnum
CREATE TYPE "FeePayer" AS ENUM ('SELLER', 'PLATFORM');

-- CreateTable
CREATE TABLE "Seller" (
    "id" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "SellerStatus" NOT NULL DEFAULT 'DRAFT',
    "tier" "SellerTier" NOT NULL DEFAULT 'NEW',
    "bio" TEXT,
    "logoUrl" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'America/New_York',
    "stripeAccountId" TEXT,
    "stripeDetailsSubmitted" BOOLEAN NOT NULL DEFAULT false,
    "stripeTransfersActive" BOOLEAN NOT NULL DEFAULT false,
    "stripeRequirementsDue" JSONB,
    "stripeSyncedAt" TIMESTAMP(3),
    "stripeSimulated" BOOLEAN NOT NULL DEFAULT false,
    "agreementAcceptedVersion" INTEGER,
    "suspendedAt" TIMESTAMP(3),
    "suspendedReason" TEXT,
    "createdByAdminId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Seller_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerMember" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "SellerMemberRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SellerMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketDocument" (
    "id" TEXT NOT NULL,
    "kind" "MarketDocKind" NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "status" "MarketDocStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketDocumentAcceptance" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sellerId" TEXT,
    "orderId" TEXT,
    "typedName" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "bodyHash" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketDocumentAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommercialTerms" (
    "id" TEXT NOT NULL,
    "scope" "TermsScope" NOT NULL,
    "scopeRef" TEXT,
    "version" INTEGER NOT NULL,
    "takeRateBps" INTEGER,
    "fixedFeeCents" INTEGER,
    "minFeeCents" INTEGER,
    "maxFeeCents" INTEGER,
    "processingPaidBy" "FeePayer",
    "commissionCapBps" INTEGER,
    "commissionFundedBy" "FeePayer",
    "memberDiscountFundedBy" "FeePayer",
    "returnWindowDays" INTEGER,
    "payoutDelayDays" INTEGER,
    "reserveBps" INTEGER,
    "holdDaysNewSeller" INTEGER,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "agreementVersion" INTEGER,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommercialTerms_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Seller_ownerUserId_key" ON "Seller"("ownerUserId");

CREATE UNIQUE INDEX "Seller_slug_key" ON "Seller"("slug");

CREATE UNIQUE INDEX "Seller_stripeAccountId_key" ON "Seller"("stripeAccountId");

CREATE INDEX "Seller_status_idx" ON "Seller"("status");

CREATE INDEX "Seller_ownerUserId_idx" ON "Seller"("ownerUserId");

CREATE INDEX "SellerMember_userId_idx" ON "SellerMember"("userId");

CREATE UNIQUE INDEX "SellerMember_sellerId_userId_key" ON "SellerMember"("sellerId", "userId");

CREATE UNIQUE INDEX "MarketDocument_kind_version_key" ON "MarketDocument"("kind", "version");

CREATE UNIQUE INDEX "MarketDocumentAcceptance_documentId_userId_sellerId_key" ON "MarketDocumentAcceptance"("documentId", "userId", "sellerId");

CREATE INDEX "CommercialTerms_scope_scopeRef_effectiveFrom_idx" ON "CommercialTerms"("scope", "scopeRef", "effectiveFrom");

ALTER TABLE "Seller" ADD CONSTRAINT "Seller_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SellerMember" ADD CONSTRAINT "SellerMember_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SellerMember" ADD CONSTRAINT "SellerMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MarketDocumentAcceptance" ADD CONSTRAINT "MarketDocumentAcceptance_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "MarketDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketDocumentAcceptance" ADD CONSTRAINT "MarketDocumentAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketDocumentAcceptance" ADD CONSTRAINT "MarketDocumentAcceptance_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Terms rows are history. Only effectiveTo (and updatedAt) may change after insert, and rows are never deleted.
CREATE FUNCTION "market_terms_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CommercialTerms rows cannot be deleted';
  END IF;
  IF (to_jsonb(NEW) - 'effectiveTo' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'effectiveTo' - 'updatedAt') THEN
    RAISE EXCEPTION 'CommercialTerms rows are immutable except effectiveTo';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "CommercialTerms_immutable" BEFORE UPDATE OR DELETE ON "CommercialTerms"
  FOR EACH ROW EXECUTE FUNCTION "market_terms_immutable"();

-- Drafts are free to change. Once published, the only change allowed is PUBLISHED to RETIRED.
CREATE FUNCTION "market_document_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'DRAFT' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Published MarketDocument rows cannot be deleted';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'updatedAt') THEN
    RAISE EXCEPTION 'Published MarketDocument rows are immutable';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (OLD."status" = 'PUBLISHED' AND NEW."status" = 'RETIRED') THEN
    RAISE EXCEPTION 'A published MarketDocument can only be retired';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MarketDocument_immutable" BEFORE UPDATE OR DELETE ON "MarketDocument"
  FOR EACH ROW EXECUTE FUNCTION "market_document_immutable"();
