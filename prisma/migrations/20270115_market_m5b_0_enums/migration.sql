-- Fixer Market M5b: values for buyer cases. Additive: one new value on an enum only the marketplace uses, and four new enums.
-- It has a migration of its own because Postgres can't use a new enum value until it's committed.

-- CreateEnum
CREATE TYPE "MarketCaseKind" AS ENUM ('RETURN', 'NOT_RECEIVED', 'NOT_AS_DESCRIBED', 'SERVICE_PROBLEM');

-- CreateEnum
CREATE TYPE "MarketCaseStatus" AS ENUM ('OPEN', 'SELLER_RESPONDED', 'AWAITING_RETURN', 'RETURN_IN_TRANSIT', 'RETURN_RECEIVED', 'ESCALATED', 'RESOLVED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "MarketCaseOutcome" AS ENUM ('REFUND_FULL', 'REFUND_PARTIAL', 'REPLACEMENT', 'NO_REFUND');

-- CreateEnum
CREATE TYPE "MarketCaseAuthor" AS ENUM ('BUYER', 'SELLER', 'ADMIN', 'SYSTEM');

-- AlterEnum
ALTER TYPE "MarketDocKind" ADD VALUE IF NOT EXISTS 'BUYER_PROTECTION';
