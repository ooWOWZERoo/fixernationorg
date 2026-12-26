-- Fixer Market M5h: the two new types the launch gate needs. Additive: nothing existing is changed.

-- CreateEnum
CREATE TYPE "MarketDrillResult" AS ENUM ('PASS', 'FAIL');

-- CreateEnum
CREATE TYPE "MarketGateStatus" AS ENUM ('SIGNED', 'WITHDRAWN');
