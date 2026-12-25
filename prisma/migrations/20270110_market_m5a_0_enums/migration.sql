-- Fixer Market M5a-2: values for payout holds, reserves and disputes. Additive: new enum values and one new enum, no tables.
-- They have a migration of their own because Postgres can't use a new enum value until it's committed.

-- AlterEnum
ALTER TYPE "PayoutHoldReason" ADD VALUE IF NOT EXISTS 'CASE';
ALTER TYPE "PayoutHoldReason" ADD VALUE IF NOT EXISTS 'FRAUD_WARNING';

-- AlterEnum
ALTER TYPE "LedgerAccount" ADD VALUE IF NOT EXISTS 'SELLER_RESERVE';
ALTER TYPE "LedgerAccount" ADD VALUE IF NOT EXISTS 'DISPUTE_CLEARING';
ALTER TYPE "LedgerAccount" ADD VALUE IF NOT EXISTS 'DISPUTE_EXPENSE';
ALTER TYPE "LedgerAccount" ADD VALUE IF NOT EXISTS 'PROTECTION_EXPENSE';

-- AlterEnum
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'RESERVE_HOLD';
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'RESERVE_RELEASE';
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'DISPUTE_WITHDRAWAL';
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'DISPUTE_REINSTATEMENT';
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'DISPUTE_FEE';
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'PROTECTION';

-- CreateEnum
CREATE TYPE "ReserveStatus" AS ENUM ('HELD', 'RELEASED', 'CONSUMED');
