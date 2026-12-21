-- Additive cart checkout structure. Existing order IDs, prices and paid values are unchanged.
ALTER TABLE "BookOrder" ALTER COLUMN "stripeCheckoutSessionId" DROP NOT NULL;
ALTER TABLE "BookOrder" ADD COLUMN "cartCheckoutId" TEXT,
  ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "stripePriceAtCheckout" TEXT;
CREATE TABLE "BookCartCheckout" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "stripeCheckoutSessionId" TEXT,
  "status" "BookOrderStatus" NOT NULL DEFAULT 'PENDING',
  "currency" TEXT NOT NULL,
  "amountPaid" INTEGER,
  "benefitsAppliedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BookCartCheckout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BookCartCheckout_stripeCheckoutSessionId_key" ON "BookCartCheckout"("stripeCheckoutSessionId");
CREATE INDEX "BookCartCheckout_userId_idx" ON "BookCartCheckout"("userId");
CREATE INDEX "BookOrder_cartCheckoutId_idx" ON "BookOrder"("cartCheckoutId");
ALTER TABLE "BookCartCheckout" ADD CONSTRAINT "BookCartCheckout_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BookOrder" ADD CONSTRAINT "BookOrder_cartCheckoutId_fkey" FOREIGN KEY ("cartCheckoutId") REFERENCES "BookCartCheckout"("id") ON DELETE SET NULL ON UPDATE CASCADE;
