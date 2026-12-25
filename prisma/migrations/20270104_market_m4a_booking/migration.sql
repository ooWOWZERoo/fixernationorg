-- Fixer Market M4a: seller hours and service bookings. Additive: three new tables, one enum and an extension.

-- Lets the exclusion constraint below compare a text id with = in a GiST index. Supported on Neon.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('PENDING_PAYMENT', 'CONFIRMED', 'AWAITING_BALANCE', 'UNPAID_BALANCE', 'COMPLETED', 'CANCELED_BY_BUYER', 'CANCELED_BY_SELLER', 'NO_SHOW', 'EXPIRED');

-- CreateTable
CREATE TABLE "AvailabilityRule" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvailabilityRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvailabilityException" (
    "id" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "closed" BOOLEAN NOT NULL,
    "startMinute" INTEGER,
    "endMinute" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvailabilityException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Booking" (
    "id" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "serviceAddress" JSONB NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "depositCents" INTEGER NOT NULL,
    "balanceCents" INTEGER NOT NULL,
    "cancelFreeHours" INTEGER NOT NULL,
    "holdExpiresAt" TIMESTAMP(3),
    "balanceDueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "confirmedByBuyerAt" TIMESTAMP(3),
    "autoReleaseAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "conversationId" TEXT,
    "rescheduleCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Booking_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AvailabilityRule_sellerId_weekday_idx" ON "AvailabilityRule"("sellerId", "weekday");

-- CreateIndex
CREATE UNIQUE INDEX "AvailabilityException_sellerId_date_key" ON "AvailabilityException"("sellerId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "Booking_orderLineId_key" ON "Booking"("orderLineId");

-- CreateIndex
CREATE INDEX "Booking_sellerId_startAt_idx" ON "Booking"("sellerId", "startAt");

-- CreateIndex
CREATE INDEX "Booking_buyerId_idx" ON "Booking"("buyerId");

-- AddForeignKey
ALTER TABLE "AvailabilityRule" ADD CONSTRAINT "AvailabilityRule_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvailabilityException" ADD CONSTRAINT "AvailabilityException_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "MarketOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "MarketListing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Everything below is in this file only. Prisma can't express it, and `prisma migrate diff` doesn't report it.
ALTER TABLE "AvailabilityRule" ADD CONSTRAINT "AvailabilityRule_hours" CHECK ("weekday" BETWEEN 0 AND 6 AND "startMinute" >= 0 AND "startMinute" < "endMinute" AND "endMinute" <= 1440);

-- Closed with no hours, or open with both. Each column is tested for NULL on its own, because a CHECK passes when its test comes out NULL.
ALTER TABLE "AvailabilityException" ADD CONSTRAINT "AvailabilityException_hours" CHECK (
  ("closed" AND "startMinute" IS NULL AND "endMinute" IS NULL)
  OR (NOT "closed" AND "startMinute" IS NOT NULL AND "endMinute" IS NOT NULL AND "startMinute" >= 0 AND "startMinute" < "endMinute" AND "endMinute" <= 1440)
);

ALTER TABLE "Booking" ADD CONSTRAINT "Booking_times" CHECK ("startAt" < "endAt");
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_amounts" CHECK ("depositCents" >= 0 AND "balanceCents" >= 0 AND "depositCents" + "balanceCents" = "priceCents");
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_hold_has_end" CHECK ("status" <> 'PENDING_PAYMENT' OR "holdExpiresAt" IS NOT NULL);

-- Rule R14: a seller has one booking at a time. Ranges include the start and leave out the end, so one visit can
-- begin the moment another finishes. tsrange, not tstzrange: these columns have no zone and always hold UTC.
-- An overdue hold still counts here, so the code expires it before it saves a new booking.
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_one_at_a_time" EXCLUDE USING gist (
  "sellerId" WITH =,
  tsrange("startAt", "endAt") WITH &&
) WHERE ("status" IN ('PENDING_PAYMENT', 'CONFIRMED', 'AWAITING_BALANCE'));
