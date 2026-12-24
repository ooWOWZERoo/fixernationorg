# V6.2 Preview isolation / verification gate

Development only; do not promote or merge before the full reconciliation.
Preview builds must use the dedicated test Neon project and the generated deployment URL on this Vercel project. The build fails before migrations on a wrong URL/database or live Stripe keys. No paid environment or new subscription is required.

## Service boundaries
- SMTP: all three mail paths simulate successful dispatch; no external email (including verification and reset). Database-based test token inspection remains available. No tokens or email contents are written to logs.
- Push: no real subscription or send; public key and subscription APIs return unavailable.
- Cloudinary: existing public assets may be displayed; image uploads and direct video signatures are disabled. No separate Cloudinary paid environment needed.
- Stripe: test keys are optional until the tests that need Stripe. Live keys/events are rejected. Test prices/products/webhook signing secret and test event delivery still need to be configured and verified before payment tests.
- Scheduled jobs: Preview cron handler is disabled even with a supplied secret. Job-dispatch integration tests need a controlled isolated invocation strategy before final release verification; they cannot be claimed as passing yet.
- Analytics: the third-party analytics SDK has been retired. Fixer Nation Insights is first-party (same-origin `/api/analytics/collect`), so Preview exercises it for real against the isolated test database. Collection stays off until a Super Admin turns it on in Analytics Settings.
- Auth and generated application links: validated deployment origin. Production canonical settings stay intact. Preview also sends noindex/noarchive headers.

## Playwright safety
Never use the live site or the production database. Set explicit PLAYWRIGHT_BASE_URL to the verified generated deployment URL and TEST_DATABASE_URL to the separately provisioned test DB; the suite validates both and checks the live Preview response marker before any test executes. Existing production QA credentials are not valid test credentials here. If deployment protection prevents the marker check, stop; arrange approved Preview access before running the tests.
Set TEST_MEMBER_EMAIL=member@fixernation-preview.test, TEST_RECIPIENT_EMAIL=recipient@fixernation-preview.test, TEST_MFA_EMAIL=mfa@fixernation-preview.test, TEST_PROVIDER_EMAIL=provider@fixernation-preview.test, TEST_AMBASSADOR_EMAIL=ambassador@fixernation-preview.test, TEST_ADMIN_EMAIL=admin@fixernation-preview.test, TEST_SUPER_ADMIN_EMAIL=superadmin@fixernation-preview.test, TEST_SELLER1_EMAIL=seller1@fixernation-preview.test. Set corresponding TEST_*_PASSWORD values to the unique fixture password via local secure environment, never commit secrets. Additional expected production content, Stripe price IDs and scheduler tests require synthetic fixtures or isolated integration configuration. No full E2E result is implied by passing the guard unit tests.

Verification: run `node --test scripts/test-db-guard.test.cjs scripts/preview-safety.test.cjs`; then first controlled Preview build and runtime smoke checks. Never run migrations or seed against Production.
