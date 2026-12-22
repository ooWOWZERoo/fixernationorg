#!/bin/sh
set -e

# Never allow a non-Preview build of the development branch, including a local checkout.
BRANCH="${VERCEL_GIT_COMMIT_REF:-}"
if [ -z "$BRANCH" ]; then
  BRANCH=$(git symbolic-ref --quiet --short HEAD 2>/dev/null || true)
fi
if [ "$BRANCH" = "development" ] && [ "${VERCEL_ENV:-}" != "preview" ]; then
  echo "[test-db] Refusing non-Preview build of development." >&2
  exit 1
fi

if [ "${VERCEL_ENV:-}" = "preview" ]; then
  # Fail before connecting if either database URL points outside the test project.
  PREVIEW_ORIGIN=$(node scripts/preview-safety.cjs)
  export NEXTAUTH_URL="$PREVIEW_ORIGIN" AUTH_URL="$PREVIEW_ORIGIN" NEXTAUTH_URL_INTERNAL="$PREVIEW_ORIGIN" NEXT_PUBLIC_APP_URL="$PREVIEW_ORIGIN"
  node scripts/test-db-guard.cjs
  DIRECT_URL=$(node -e 'process.stdout.write(require("./scripts/test-db-guard.cjs").testDatabaseUrls().directUrl)')
  export DIRECT_URL
  node scripts/migrate-test-db.cjs
else
  # Preserve the existing production migration process.
  DIRECT_URL=$(echo "$DATABASE_URL" | python3 -c "
import sys
u = sys.stdin.read().strip()
print(u.replace('-pooler.', '.'))
")
  export DIRECT_URL
  npx prisma migrate deploy
fi

npx prisma generate
if [ "${VERCEL_ENV:-}" = "preview" ] && [ "${FNO_SEED_TEST_DATA:-}" = "1" ]; then
  node scripts/seed-test-db.cjs
fi
# Read-only route reconciliation from the complete source tree; only for isolated Preview.
if [ "${VERCEL_ENV:-}" = "preview" ]; then
  node scripts/audit-v62-routes.mjs /tmp/v62-route-audit.json
  node --test scripts/test-db-guard.test.cjs scripts/preview-safety.test.cjs scripts/signin-destination.test.cjs tests/unit/*.test.mjs
fi
npx next build
