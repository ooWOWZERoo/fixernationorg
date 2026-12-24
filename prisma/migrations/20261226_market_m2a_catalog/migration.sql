-- Fixer Market M2a: categories, listings, variants, media, shipping profiles and service details.
-- Additive only. No existing table or enum is altered. ProductMediaKind is reused as it is.

-- CreateEnum
CREATE TYPE "ListingType" AS ENUM ('GOODS_PHYSICAL', 'GOODS_DIGITAL', 'SERVICE');

-- CreateEnum
CREATE TYPE "ListingStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'UNPUBLISHED');

-- CreateTable
CREATE TABLE "MarketCategory" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "taxCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketListing" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "type" "ListingType" NOT NULL,
    "status" "ListingStatus" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "taxCode" TEXT,
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "handlingDays" INTEGER,
    "shippingProfileId" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketListing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketListingVariant" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "sku" TEXT,
    "label" TEXT NOT NULL,
    "priceCents" INTEGER,
    "stockQty" INTEGER,
    "reservedQty" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketListingVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketListingMedia" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "kind" "ProductMediaKind" NOT NULL,
    "url" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketListingMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShippingProfile" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "flatRateCents" INTEGER NOT NULL,
    "freeOverCents" INTEGER,
    "handlingDays" INTEGER NOT NULL,
    "shipFromZip" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShippingProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceListingDetail" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "depositBps" INTEGER NOT NULL,
    "cancelFreeHours" INTEGER,
    "cancelPolicyNote" TEXT,
    "leadTimeHours" INTEGER NOT NULL,
    "licenseNote" TEXT,
    "insuranceNote" TEXT,
    "serviceAreaNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceListingDetail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketListingTerritory" (
    "id" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "territoryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketListingTerritory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketCategory_slug_key" ON "MarketCategory"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "MarketListing_slug_key" ON "MarketListing"("slug");

-- CreateIndex
CREATE INDEX "MarketListing_status_categoryId_idx" ON "MarketListing"("status", "categoryId");

-- CreateIndex
CREATE INDEX "MarketListing_sellerId_status_idx" ON "MarketListing"("sellerId", "status");

-- CreateIndex
CREATE INDEX "MarketListing_slug_idx" ON "MarketListing"("slug");

-- CreateIndex
CREATE INDEX "MarketListingVariant_listingId_idx" ON "MarketListingVariant"("listingId");

-- CreateIndex
CREATE INDEX "MarketListingMedia_listingId_sortOrder_idx" ON "MarketListingMedia"("listingId", "sortOrder");

-- CreateIndex
CREATE INDEX "ShippingProfile_sellerId_idx" ON "ShippingProfile"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceListingDetail_listingId_key" ON "ServiceListingDetail"("listingId");

-- CreateIndex
CREATE INDEX "MarketListingTerritory_territoryId_idx" ON "MarketListingTerritory"("territoryId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketListingTerritory_listingId_territoryId_key" ON "MarketListingTerritory"("listingId", "territoryId");

-- AddForeignKey
ALTER TABLE "MarketCategory" ADD CONSTRAINT "MarketCategory_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "MarketCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListing" ADD CONSTRAINT "MarketListing_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListing" ADD CONSTRAINT "MarketListing_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "MarketCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListing" ADD CONSTRAINT "MarketListing_shippingProfileId_fkey" FOREIGN KEY ("shippingProfileId") REFERENCES "ShippingProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListingVariant" ADD CONSTRAINT "MarketListingVariant_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListingMedia" ADD CONSTRAINT "MarketListingMedia_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingProfile" ADD CONSTRAINT "ShippingProfile_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceListingDetail" ADD CONSTRAINT "ServiceListingDetail_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListingTerritory" ADD CONSTRAINT "MarketListingTerritory_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketListingTerritory" ADD CONSTRAINT "MarketListingTerritory_territoryId_fkey" FOREIGN KEY ("territoryId") REFERENCES "Territory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A reservation can never go below zero. The upper limit (stockQty) is enforced by the app.
ALTER TABLE "MarketListingVariant" ADD CONSTRAINT "MarketListingVariant_reservedQty_check" CHECK ("reservedQty" >= 0);
