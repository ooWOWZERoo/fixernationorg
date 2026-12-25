-- Fixer Market M3a: orders, payments and payout holds, plus the approved rules as settings.
-- Additive only: new enums and tables, one nullable column on Seller, and new indexes and keys on
-- the ledger and acceptance tables. Every key here is ON DELETE RESTRICT. The ledger and acceptance
-- tables refuse updates, so SET NULL would fail there, and order rows are never deleted.

-- CreateEnum
CREATE TYPE "MarketOrderStatus" AS ENUM ('PENDING', 'PAID', 'CANCELED', 'EXPIRED', 'REFUNDED', 'PARTIALLY_REFUNDED');

-- CreateEnum
CREATE TYPE "SubOrderStatus" AS ENUM ('PENDING', 'PAID', 'ACCEPTED', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'CANCELED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "MarketPaymentKind" AS ENUM ('FULL', 'DEPOSIT', 'BALANCE');

-- CreateEnum
CREATE TYPE "MarketPaymentStatus" AS ENUM ('OPEN', 'PAID', 'EXPIRED', 'CANCELED');

-- CreateEnum
CREATE TYPE "DeliveredBy" AS ENUM ('BUYER', 'AUTO', 'ADMIN');

-- CreateEnum
CREATE TYPE "PayoutHoldReason" AS ENUM ('MANUAL', 'CHARGEBACK', 'SELLER_REVIEW');

-- AlterTable
ALTER TABLE "Seller" ADD COLUMN "activatedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MarketOrder" (
    "id" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "status" "MarketOrderStatus" NOT NULL DEFAULT 'PENDING',
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "subtotalCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL,
    "taxCalculated" BOOLEAN NOT NULL DEFAULT false,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "transferGroup" TEXT NOT NULL,
    "promoCode" TEXT,
    "promoAffiliateId" TEXT,
    "buyerTermsVersion" INTEGER,
    "shippingAddress" JSONB,
    "paidAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "reviewReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketSubOrder" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "status" "SubOrderStatus" NOT NULL DEFAULT 'PENDING',
    "itemsCents" INTEGER NOT NULL,
    "shippingCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "platformFeeCents" INTEGER NOT NULL,
    "fixedFeeCents" INTEGER NOT NULL DEFAULT 0,
    "processingFeeCents" INTEGER,
    "commissionCents" INTEGER NOT NULL DEFAULT 0,
    "sellerNetCents" INTEGER NOT NULL,
    "shippingDiscountCents" INTEGER NOT NULL DEFAULT 0,
    "shippingRefundedCents" INTEGER NOT NULL DEFAULT 0,
    "shippingProfileSnapshot" JSONB,
    "handlingDays" INTEGER,
    "acceptedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "carrier" TEXT,
    "trackingNumber" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "deliveredBy" "DeliveredBy",
    "completedAt" TIMESTAMP(3),
    "payoutEligibleAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "canceledBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketSubOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketOrderLine" (
    "id" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "variantId" TEXT,
    "titleSnapshot" TEXT NOT NULL,
    "skuSnapshot" TEXT,
    "type" "ListingType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceCents" INTEGER NOT NULL,
    "grossCents" INTEGER NOT NULL,
    "discountCents" INTEGER NOT NULL DEFAULT 0,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "platformFeeCents" INTEGER NOT NULL,
    "fixedFeeShareCents" INTEGER NOT NULL DEFAULT 0,
    "processingFeeCents" INTEGER,
    "commissionCents" INTEGER NOT NULL DEFAULT 0,
    "commissionAffiliateId" TEXT,
    "commissionBlockedReason" TEXT,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "termsSnapshot" JSONB NOT NULL,
    "termsHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketPayment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "MarketPaymentKind" NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" "MarketPaymentStatus" NOT NULL DEFAULT 'OPEN',
    "amountCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL,
    "stripeCheckoutSessionId" TEXT,
    "stripePaymentIntentId" TEXT,
    "stripeChargeId" TEXT,
    "processingFeeCents" INTEGER,
    "refundedCents" INTEGER NOT NULL DEFAULT 0,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketPayoutHold" (
    "id" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "reason" "PayoutHoldReason" NOT NULL,
    "refId" TEXT NOT NULL DEFAULT '',
    "note" TEXT,
    "placedBy" TEXT NOT NULL,
    "placedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),
    "releasedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketPayoutHold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketOrder_transferGroup_key" ON "MarketOrder"("transferGroup");

-- CreateIndex
CREATE INDEX "MarketOrder_buyerId_createdAt_idx" ON "MarketOrder"("buyerId", "createdAt");

-- CreateIndex
CREATE INDEX "MarketOrder_status_expiresAt_idx" ON "MarketOrder"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "MarketSubOrder_sellerId_status_idx" ON "MarketSubOrder"("sellerId", "status");

-- CreateIndex
CREATE INDEX "MarketSubOrder_status_payoutEligibleAt_idx" ON "MarketSubOrder"("status", "payoutEligibleAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketSubOrder_orderId_sellerId_key" ON "MarketSubOrder"("orderId", "sellerId");

-- CreateIndex
CREATE INDEX "MarketOrderLine_subOrderId_idx" ON "MarketOrderLine"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketOrderLine_listingId_idx" ON "MarketOrderLine"("listingId");

-- CreateIndex
CREATE INDEX "MarketOrderLine_variantId_idx" ON "MarketOrderLine"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketPayment_stripeCheckoutSessionId_key" ON "MarketPayment"("stripeCheckoutSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketPayment_stripePaymentIntentId_key" ON "MarketPayment"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "MarketPayment_stripeChargeId_key" ON "MarketPayment"("stripeChargeId");

-- CreateIndex
CREATE INDEX "MarketPayment_status_expiresAt_idx" ON "MarketPayment"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "MarketPayment_orderId_kind_attempt_key" ON "MarketPayment"("orderId", "kind", "attempt");

-- CreateIndex
CREATE INDEX "MarketPayoutHold_subOrderId_idx" ON "MarketPayoutHold"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketPayoutHold_sellerId_idx" ON "MarketPayoutHold"("sellerId");

-- CreateIndex
CREATE INDEX "MarketDocumentAcceptance_orderId_idx" ON "MarketDocumentAcceptance"("orderId");

-- CreateIndex
CREATE INDEX "MarketLedgerEntry_subOrderId_idx" ON "MarketLedgerEntry"("subOrderId");

-- AddForeignKey
ALTER TABLE "MarketDocumentAcceptance" ADD CONSTRAINT "MarketDocumentAcceptance_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketLedgerEntry" ADD CONSTRAINT "MarketLedgerEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketLedgerEntry" ADD CONSTRAINT "MarketLedgerEntry_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketLedgerEntry" ADD CONSTRAINT "MarketLedgerEntry_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "MarketOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketOrder" ADD CONSTRAINT "MarketOrder_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSubOrder" ADD CONSTRAINT "MarketSubOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketSubOrder" ADD CONSTRAINT "MarketSubOrder_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketOrderLine" ADD CONSTRAINT "MarketOrderLine_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketOrderLine" ADD CONSTRAINT "MarketOrderLine_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketOrderLine" ADD CONSTRAINT "MarketOrderLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "MarketListingVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketPayment" ADD CONSTRAINT "MarketPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketPayoutHold" ADD CONSTRAINT "MarketPayoutHold_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketPayoutHold" ADD CONSTRAINT "MarketPayoutHold_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One open payment per order. Partial indexes can't be written in schema.prisma.
CREATE UNIQUE INDEX "MarketPayment_one_open_per_order" ON "MarketPayment"("orderId") WHERE "status" = 'OPEN';

-- One active hold per sub-order, reason and reference. A released one can be placed again.
CREATE UNIQUE INDEX "MarketPayoutHold_one_active" ON "MarketPayoutHold"("subOrderId", "reason", "refId") WHERE "releasedAt" IS NULL;

-- What was sold, at what price and on which terms never changes after the order is made.
CREATE FUNCTION "market_order_line_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."termsSnapshot", NEW."termsHash", NEW."unitPriceCents", NEW."grossCents", NEW."platformFeeCents", NEW."fixedFeeShareCents", NEW."quantity", NEW."listingId", NEW."variantId")
     IS DISTINCT FROM
     (OLD."termsSnapshot", OLD."termsHash", OLD."unitPriceCents", OLD."grossCents", OLD."platformFeeCents", OLD."fixedFeeShareCents", OLD."quantity", OLD."listingId", OLD."variantId") THEN
    RAISE EXCEPTION 'MarketOrderLine: the item, price, quantity, fee and terms cannot change after the order is made';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MarketOrderLine_immutable" BEFORE UPDATE ON "MarketOrderLine"
  FOR EACH ROW EXECUTE FUNCTION "market_order_line_immutable"();

CREATE FUNCTION "market_sub_order_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."sellerId", NEW."shippingProfileSnapshot") IS DISTINCT FROM (OLD."sellerId", OLD."shippingProfileSnapshot") THEN
    RAISE EXCEPTION 'MarketSubOrder: the seller and shipping profile cannot change after the order is made';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MarketSubOrder_immutable" BEFORE UPDATE ON "MarketSubOrder"
  FOR EACH ROW EXECUTE FUNCTION "market_sub_order_immutable"();

-- Sellers who are or were active started, as far as we can tell, when they were created.
UPDATE "Seller" SET "activatedAt" = "createdAt" WHERE "status" IN ('ACTIVE', 'SUSPENDED') AND "activatedAt" IS NULL;

-- The approved rules (docs/market/APPROVED_RULES.md). The code has no fallback for these.
INSERT INTO "Setting" ("key", "value", "updatedAt") VALUES
  ('market.rules.autoDeliveryDays', '14', CURRENT_TIMESTAMP),
  ('market.rules.payoutDelayDays', '7', CURRENT_TIMESTAMP),
  ('market.rules.payoutCadence', 'weekly:MON', CURRENT_TIMESTAMP),
  ('market.rules.newSellerDelayDays', '14', CURRENT_TIMESTAMP),
  ('market.rules.newSellerPeriodDays', '90', CURRENT_TIMESTAMP),
  ('market.rules.reservationMinutes', '30', CURRENT_TIMESTAMP),
  ('market.rules.balanceDueDays', '7', CURRENT_TIMESTAMP),
  ('market.rules.serviceReleaseDays', '7', CURRENT_TIMESTAMP),
  ('market.rules.cancelFreeHours', '48', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
