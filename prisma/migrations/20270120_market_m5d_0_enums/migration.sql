-- Fixer Market M5d: the one new type chargebacks need. Additive: nothing existing is changed.
-- The dispute accounts, entry types and hold reasons came with M5a.

-- CreateEnum
CREATE TYPE "MarketChargebackDecision" AS ENUM ('CHALLENGE', 'ACCEPT');
