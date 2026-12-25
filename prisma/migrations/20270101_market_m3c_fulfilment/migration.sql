-- Fixer Market M3c: seller fulfilment. Additive: one index and two CHECK constraints, no new columns.

-- Looks up what to deliver automatically: shipped, and for long enough.
CREATE INDEX "MarketSubOrder_status_shippedAt_idx" ON "MarketSubOrder"("status", "shippedAt");

-- Rule R3: nothing ships without a carrier and a tracking number. The code asks for both too.
-- Each column is tested for NULL on its own, because a CHECK passes when its test comes out NULL.
ALTER TABLE "MarketSubOrder" ADD CONSTRAINT "MarketSubOrder_shipped_needs_tracking" CHECK (
  "shippedAt" IS NULL OR (
    "carrier" IS NOT NULL AND length(btrim("carrier")) > 0
    AND "trackingNumber" IS NOT NULL AND length(btrim("trackingNumber")) > 0
  )
);

-- A part marked shipped has a ship date, so the check above can't be skipped by leaving it out.
ALTER TABLE "MarketSubOrder" ADD CONSTRAINT "MarketSubOrder_shipped_has_date" CHECK ("status" <> 'SHIPPED' OR "shippedAt" IS NOT NULL);
