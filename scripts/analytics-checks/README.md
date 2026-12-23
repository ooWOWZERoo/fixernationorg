# Insights SQL and request checks

These files check Fixer Nation Insights (collection, live counts, reports and daily summaries) against a real Postgres and real signed tokens.
They are not part of the Playwright suite and do not touch Preview or Production.

Start a throwaway database (any local Postgres 16 works, this uses Docker), then run both:

```bash
docker run -d --rm --name fno-insights-scratch-pg -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=insights -p 127.0.0.1:55444:5432 postgres:16
sleep 6
export ANALYTICS_SCRATCH_DB_URL="postgresql://postgres:scratch@127.0.0.1:55444/insights"
node --import ./scripts/analytics-checks/register.mjs --test --test-concurrency=1 scripts/analytics-checks/store.check.mjs scripts/analytics-checks/reports.check.mjs scripts/analytics-checks/request.check.mjs scripts/analytics-checks/funnels.check.mjs scripts/analytics-checks/engagement.check.mjs scripts/analytics-checks/growth.check.mjs
docker stop fno-insights-scratch-pg
```

Run them one at a time (`--test-concurrency=1`), because each file resets the same scratch database.

`store.check.mjs` and `reports.check.mjs` refuse to run unless the URL points at 127.0.0.1 or localhost, because it drops the `public` schema first.
