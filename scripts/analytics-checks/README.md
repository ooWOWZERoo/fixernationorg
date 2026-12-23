# Insights SQL and request checks

These two files check Fixer Nation Insights against a real Postgres and real signed tokens.
They are not part of the Playwright suite and do not touch Preview or Production.

Start a throwaway database (any local Postgres 16 works, this uses Docker), then run both:

```bash
docker run -d --rm --name fno-insights-scratch-pg -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=insights -p 127.0.0.1:55444:5432 postgres:16
sleep 6
export ANALYTICS_SCRATCH_DB_URL="postgresql://postgres:scratch@127.0.0.1:55444/insights"
node --import ./scripts/analytics-checks/register.mjs --test scripts/analytics-checks/store.check.mjs scripts/analytics-checks/request.check.mjs
docker stop fno-insights-scratch-pg
```

`store.check.mjs` refuses to run unless the URL points at 127.0.0.1 or localhost, because it drops the `public` schema first.
