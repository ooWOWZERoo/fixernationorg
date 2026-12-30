-- Fixer Market: the Prohibited Items Policy becomes a published document kind. On its own because Postgres can't use a new enum value until it's committed.
ALTER TYPE "MarketDocKind" ADD VALUE IF NOT EXISTS 'PROHIBITED_ITEMS';
