-- Fixer Market M5b: buyer cases (returns and problems) and their messages. Additive: two new tables. Nothing existing is changed.

-- CreateTable
CREATE TABLE "MarketCase" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "subOrderId" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "bookingId" TEXT,
    "buyerId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "kind" "MarketCaseKind" NOT NULL,
    "status" "MarketCaseStatus" NOT NULL DEFAULT 'OPEN',
    "quantity" INTEGER NOT NULL,
    "buyerStatement" TEXT NOT NULL,
    "requestedCents" INTEGER NOT NULL,
    "policySnapshot" JSONB NOT NULL,
    "protectionDocumentId" TEXT,
    "sellerDueAt" TIMESTAMP(3),
    "proposedOutcome" "MarketCaseOutcome",
    "proposedCents" INTEGER,
    "sellerRespondedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "returnCarrier" TEXT,
    "returnTracking" TEXT,
    "returnReceivedAt" TIMESTAMP(3),
    "outcome" "MarketCaseOutcome",
    "resolvedCents" INTEGER,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "marketRefundId" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketCaseMessage" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "authorRole" "MarketCaseAuthor" NOT NULL,
    "body" TEXT NOT NULL,
    "adminOnly" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketCaseMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MarketCase_marketRefundId_key" ON "MarketCase"("marketRefundId");

-- CreateIndex
CREATE INDEX "MarketCase_status_sellerDueAt_idx" ON "MarketCase"("status", "sellerDueAt");

-- CreateIndex
CREATE INDEX "MarketCase_sellerId_status_idx" ON "MarketCase"("sellerId", "status");

-- CreateIndex
CREATE INDEX "MarketCase_buyerId_idx" ON "MarketCase"("buyerId");

-- CreateIndex
CREATE INDEX "MarketCase_orderId_idx" ON "MarketCase"("orderId");

-- CreateIndex
CREATE INDEX "MarketCase_subOrderId_idx" ON "MarketCase"("subOrderId");

-- CreateIndex
CREATE INDEX "MarketCase_lineId_idx" ON "MarketCase"("lineId");

-- CreateIndex
CREATE INDEX "MarketCaseMessage_caseId_createdAt_idx" ON "MarketCaseMessage"("caseId", "createdAt");

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_subOrderId_fkey" FOREIGN KEY ("subOrderId") REFERENCES "MarketSubOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "MarketOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_protectionDocumentId_fkey" FOREIGN KEY ("protectionDocumentId") REFERENCES "MarketDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_marketRefundId_fkey" FOREIGN KEY ("marketRefundId") REFERENCES "MarketRefund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarketCaseMessage" ADD CONSTRAINT "MarketCaseMessage_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "MarketCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One unresolved case per order line. A partial index can't be written in schema.prisma.
CREATE UNIQUE INDEX "MarketCase_one_unresolved_per_line" ON "MarketCase"("lineId") WHERE "status" NOT IN ('RESOLVED', 'WITHDRAWN');

ALTER TABLE "MarketCase" ADD CONSTRAINT "MarketCase_amounts"
    CHECK ("quantity" > 0 AND "requestedCents" > 0 AND ("proposedCents" IS NULL OR "proposedCents" >= 0) AND ("resolvedCents" IS NULL OR "resolvedCents" >= 0));

-- Case messages are evidence, so they can only be added.
CREATE FUNCTION "market_case_message_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'MarketCaseMessage is append-only: % is not allowed', TG_OP;
END;
$$;
CREATE TRIGGER "MarketCaseMessage_append_only" BEFORE UPDATE OR DELETE ON "MarketCaseMessage"
  FOR EACH ROW EXECUTE FUNCTION "market_case_message_append_only"();
-- TRUNCATE skips row triggers, so it needs its own.
CREATE TRIGGER "MarketCaseMessage_no_truncate" BEFORE TRUNCATE ON "MarketCaseMessage"
  FOR EACH STATEMENT EXECUTE FUNCTION "market_case_message_append_only"();
