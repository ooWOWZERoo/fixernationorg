-- Fixer Market M5e: verified-purchase reviews. Additive: three enums and four new tables. Nothing existing is changed.
-- Every review belongs to one order line (unique), so "verified purchase" is a fact of the row, never a column someone sets.
-- authorUserId and the reply's authorUserId are set null if the account is removed. The review and its line stay.
-- There is deliberately no "negative" code: a review can only be turned down for one of the six reasons below.

-- CreateEnum
CREATE TYPE "MarketReviewStatus" AS ENUM ('PENDING', 'PUBLISHED', 'REJECTED', 'REMOVED');

-- CreateEnum
CREATE TYPE "MarketReviewCode" AS ENUM ('PERSONAL_INFORMATION', 'ABUSIVE_OR_OBSCENE', 'DISCRIMINATORY', 'FALSE_OR_MISLEADING', 'SUSPECTED_FAKE', 'UNRELATED');

-- CreateEnum
CREATE TYPE "MarketReviewReportStatus" AS ENUM ('OPEN', 'ACTIONED', 'DISMISSED');

-- CreateTable
CREATE TABLE "MarketReview" (
    "id" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "authorLabel" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT,
    "body" TEXT NOT NULL,
    "status" "MarketReviewStatus" NOT NULL DEFAULT 'PENDING',
    "moderationCode" "MarketReviewCode",
    "moderationNote" TEXT,
    "moderatedBy" TEXT,
    "moderatedAt" TIMESTAMP(3),
    "editedAt" TIMESTAMP(3),
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "windowDays" INTEGER NOT NULL,
    "premoderated" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketReviewReply" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "body" TEXT NOT NULL,
    "status" "MarketReviewStatus" NOT NULL DEFAULT 'PENDING',
    "moderationCode" "MarketReviewCode",
    "moderationNote" TEXT,
    "moderatedBy" TEXT,
    "moderatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketReviewReply_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketReviewReport" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "reportedBy" TEXT NOT NULL,
    "reason" "MarketReviewCode" NOT NULL,
    "note" TEXT,
    "status" "MarketReviewReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketReviewReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketReviewRequest" (
    "id" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "windowDays" INTEGER NOT NULL,
    "skipped" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketReviewRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketReview_orderLineId_key" ON "MarketReview"("orderLineId");

-- CreateIndex
CREATE INDEX "MarketReview_listingId_status_idx" ON "MarketReview"("listingId", "status");

-- CreateIndex
CREATE INDEX "MarketReview_sellerId_status_idx" ON "MarketReview"("sellerId", "status");

-- CreateIndex
CREATE INDEX "MarketReview_status_createdAt_idx" ON "MarketReview"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketReviewReply_reviewId_key" ON "MarketReviewReply"("reviewId");

-- CreateIndex
CREATE INDEX "MarketReviewReply_status_createdAt_idx" ON "MarketReviewReply"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MarketReviewReport_status_createdAt_idx" ON "MarketReviewReport"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketReviewReport_reviewId_sellerId_key" ON "MarketReviewReport"("reviewId", "sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketReviewRequest_orderLineId_key" ON "MarketReviewRequest"("orderLineId");

-- AddForeignKey
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "MarketOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewReply" ADD CONSTRAINT "MarketReviewReply_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "MarketReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewReply" ADD CONSTRAINT "MarketReviewReply_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewReply" ADD CONSTRAINT "MarketReviewReply_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewReport" ADD CONSTRAINT "MarketReviewReport_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "MarketReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewReport" ADD CONSTRAINT "MarketReviewReport_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketReviewRequest" ADD CONSTRAINT "MarketReviewRequest_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "MarketOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A rating is one to five stars.
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_rating_range" CHECK ("rating" BETWEEN 1 AND 5);

-- A review or reply that was turned down, or taken down afterwards, has to say which of the six reasons it was.
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_turned_down_has_code" CHECK ("status" NOT IN ('REJECTED', 'REMOVED') OR "moderationCode" IS NOT NULL);
ALTER TABLE "MarketReviewReply" ADD CONSTRAINT "MarketReviewReply_turned_down_has_code" CHECK ("status" NOT IN ('REJECTED', 'REMOVED') OR "moderationCode" IS NOT NULL);

-- The window is at least a day, and nothing here holds more text than the app allows.
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_window_days" CHECK ("windowDays" >= 1);
ALTER TABLE "MarketReviewRequest" ADD CONSTRAINT "MarketReviewRequest_window_days" CHECK ("windowDays" >= 1);
ALTER TABLE "MarketReview" ADD CONSTRAINT "MarketReview_text_length" CHECK (char_length("body") BETWEEN 1 AND 4000 AND ("title" IS NULL OR char_length("title") <= 200));
ALTER TABLE "MarketReviewReply" ADD CONSTRAINT "MarketReviewReply_text_length" CHECK (char_length("body") BETWEEN 1 AND 4000);
