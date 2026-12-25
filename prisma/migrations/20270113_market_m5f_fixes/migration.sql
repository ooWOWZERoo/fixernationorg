-- Fixer Market M5f fixes: a VERIFIED credential must say who checked it, and where and what they saw can't be blank.
-- Additive: one new check. The check from 20270111 stays as it is.

-- The app has always recorded all three, so this should match nothing outside test data. A badge with no record of
-- its check can't stand, and leaving it would stop the check below from being added.
UPDATE "MarketSellerCredential"
SET "status" = 'REVOKED', "decidedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP,
    "decisionNote" = 'We have no full record of this check, so the badge came off. Please send it again.'
WHERE "status" = 'VERIFIED'
  AND ("verifiedBy" IS NULL OR "verifiedBy" !~ '[^[:space:]]' OR "checkedSource" !~ '[^[:space:]]' OR "checkedNote" !~ '[^[:space:]]');

ALTER TABLE "MarketSellerCredential" ADD CONSTRAINT "MarketSellerCredential_verified_who_and_what"
    CHECK ("status" <> 'VERIFIED' OR (
        "verifiedBy" IS NOT NULL AND "verifiedBy" ~ '[^[:space:]]'
        AND "checkedSource" IS NOT NULL AND "checkedSource" ~ '[^[:space:]]'
        AND "checkedNote" IS NOT NULL AND "checkedNote" ~ '[^[:space:]]'
    )) NOT VALID;
ALTER TABLE "MarketSellerCredential" VALIDATE CONSTRAINT "MarketSellerCredential_verified_who_and_what";
