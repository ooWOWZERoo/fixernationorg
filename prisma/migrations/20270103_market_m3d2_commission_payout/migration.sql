-- Fixer Market M3d-2: affiliate commission paid by hand, outside Stripe. Additive: two enum values, no tables.
-- They have a migration of their own because Postgres can't use a new enum value until it's committed.

-- AlterEnum
ALTER TYPE "LedgerAccount" ADD VALUE IF NOT EXISTS 'EXTERNAL_PAYMENTS';

-- AlterEnum
ALTER TYPE "LedgerEntryType" ADD VALUE IF NOT EXISTS 'COMMISSION_PAYOUT';
