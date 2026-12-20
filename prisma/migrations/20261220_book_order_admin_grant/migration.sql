-- Distinguishes an admin-granted test book order (no payment collected)
-- from a real Stripe purchase, so test orders never get counted as revenue.
CREATE TYPE "BookOrderSource" AS ENUM ('STRIPE', 'ADMIN_GRANT');
ALTER TABLE "BookOrder" ADD COLUMN "source" "BookOrderSource" NOT NULL DEFAULT 'STRIPE';
