# Fixer Nation V6.2 - isolated test database

The development branch uses the separate Neon test project `fixernation-test` (project `patient-resonance-42608501`, endpoint `ep-cold-star-bnckvvdh`). No production records are copied.

## Safety and migration replay

- The Preview build and Prisma runtime reject database URLs outside the exact test endpoint/database/role allow-list.
- The development branch must be built in explicit Vercel Preview mode (including local checkouts), and the legacy SSH deployment job runs only from main.
- The repository has 84 existing Prisma migrations. A fresh installation has a historical ordering issue: `20260815_sp16_stripe_checkout` modifies `OnboardingRecord`, which `20260815_sp5_onboarding_record` creates. The test-only runner first applies the earlier migrations and sp5 from an unchanged temporary copy, then applies the complete original directory. Prisma records the real migration names and checksums itself; no historical SQL is rewritten or marked applied manually.
- Failed or partially applied migrations stop the runner. Do not reset, use db push, or resolve a migration without reviewing the exact failure.
- To run directly on a trusted machine with dependencies installed, set DATABASE_URL only to the test URL (never use a production environment file), leave DIRECT_URL unset or set to its unpooled test counterpart, and run `node scripts/migrate-test-db.cjs`. The script validates the endpoint before making a connection.
- Preview deployment builds remain disabled until the release owner enables them. Never run the production deployment workflow from the test branch.

## Fixtures

Set the Preview-only secret `FNO_TEST_SEED_PASSWORD` to a unique password of at least 16 characters. When the Preview-only config `FNO_SEED_TEST_DATA=1` is present, the guarded build seeds synthetic accounts and content after client generation; after the initial successful seed, remove the flag to avoid repeating it on every build. On a trusted machine, the same seed script may be invoked explicitly using only the validated test URL and secret.

Account email identifiers (all reserved .test addresses): visitor, member, provider, ambassador, affiliate, admin, superadmin @fixernation-preview.test. Fixture payments are manual grants, and paid checkout/webhook testing is deferred until test Stripe keys and prices are configured. Seeded pricing is sample data, not a change to production pricing. Seeded campaigns are draft-only; no emails, pushes, payment calls, or external uploads occur during seeding.

Fixtures cover content, group feed, event RSVP, member plan, pathways and challenges, check-ins, private reflections, provider/ambassador/affiliate roles, application queue, territory requests, questions and draft CRM campaigns. All remaining live workflow checks and permissions must be exercised using Preview after the baseline deploy. The fixture script is idempotent by stable test IDs, with a refreshed password hash on explicit seed reruns. Test account passwords must not be committed or sent in chat.

### Fixer Market ledger rows are permanent

`MarketLedgerEntry` is append-only: a database trigger refuses every UPDATE, DELETE and TRUNCATE. Seed scripts and e2e teardown must never try to delete or reset ledger rows, or the sellers and affiliates those rows refer to. To undo a test posting, post a compensating journal. Give test orders unique ids so their journals never collide.
