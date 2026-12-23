# Fixer Nation Insights

First-party website analytics inside the existing admin **Analytics & intelligence** section. This document describes what is built. It is updated each phase.

**Status:** Phase 1 (foundation and real-time) built on branch `insights/phase1`, not deployed. Collection ships **off**.

## What Phase 1 includes

- Consent banner and a "Privacy choices" footer link (public site).
- Browser tracker, a collection endpoint, visitor and session handling, and live presence.
- **Real-Time Activity** (`/admin/insights/realtime`) and **Analytics Settings** (`/admin/insights/settings`).
- A **Live visitors** tile on the main admin dashboard.
- An hourly cleanup job (`analytics-maintenance`).
- The third-party HeyCatch SDK is retired (see Known changes).

Later phases (command center, funnels, member engagement, AI) are not built. The tab bar only lists sections that exist.

## Where it lives

| Piece | Path |
|---|---|
| Navigation | one item, "Fixer Nation Insights", in the `analytics` entry of `src/lib/admin-workspaces.ts`. Tabs: `src/lib/analytics/nav.ts` |
| Rules and settings | `src/lib/analytics/` (`config`, `events`, `sanitize`, `device`, `session`, `exclusions`) |
| Request handling | `src/lib/analytics/request.ts`, `src/pages/api/analytics/collect.ts`, `src/pages/api/public/analytics-config.ts` |
| Database access | `src/lib/analytics/store.ts` (plain SQL, one place) |
| Admin APIs | `src/pages/api/admin/insights/realtime.ts`, `settings.ts` |
| Browser | `src/lib/analytics/tracker.ts`, `consent.ts`, `src/components/analytics/` |
| Admin pages | `src/pages/admin/insights/`, `src/components/admin/insights/` |
| Cleanup job | `analytics-maintenance` in `src/pages/api/cron.ts`, scheduled in `vercel.json` |

## How counting works (definitions)

- **Visitor.** A browser with the first-party cookie `fn_vid` (random id, 13 months). It estimates browsers, not people. The same person on two devices is two visitors. A visitor is linked to an account only when they are signed in and have allowed analytics.
- **Session (visit).** Starts on the first event from a visitor, or after 30 idle minutes (configurable 5 to 120). Cookie `fn_sid`, extended on activity. Time comes from the server, never the browser.
- **New vs returning.** A session is "new visitor" if the visitor row did not exist when it started.
- **Currently active.** A heartbeat (or page action) arrived within the last 90 seconds (configurable). Several tabs in one browser share a session, so they count once. A hidden tab sends no heartbeats. A visible tab with no interaction for 3 minutes stops sending them.
- **Engaged session.** At least 10 seconds of visible, active time, or two or more page views. **Bounce** (used from Phase 2) is a session that is not engaged.
- **Engagement time.** Seconds the page was visible with a click, key, scroll or touch in the previous 30 seconds. Capped at 30 minutes per page.
- Heartbeats are **not stored as events**. Presence is one row per session that is overwritten, plus one small row per active minute (kept 3 hours) for the 30-minute chart.

## Events

Defined in `src/lib/analytics/events.ts`. The browser may send: `page_view`, `page_engagement`, `scroll_depth` (25/50/75/100), `cta_click` (elements marked `data-track-cta="name"`), `outbound_click` (host only), `file_download`, `page_not_found`, `client_error` (kind only). Business outcomes (`registration_completed`, `purchase_completed`, `membership_activated` and so on) are named in the registry but can only come from the server, and are not emitted until Phase 3. Anything not in the registry, or any property not listed for an event, is dropped.

## What is never collected

IP addresses, full URLs, query strings (only `utm_*`, a valid-looking `ref` code and `promo` code are read), the text of the page, form contents, error messages, the user agent string (only browser, OS and device families are kept), exact screen width (a bucket), exact location (country and state only).
Pages that are never tracked: `/admin*`, `/api*`, `/design*`, `/network/messages*`, `/account/checkin`, `/account/reflections`, `/account/focus`, `/invite*`, `/reset-password`, `/forgot-password`, `/verify*`, `/unsubscribe*`. Slugs are kept only for blog, Morning Boost, resources, events, pathways and challenges (never issue topics). The not-found page never records the address that was tried.

## Consent and exclusions

- Nothing is collected until the visitor chooses **Allow analytics**. The choice is a first-party cookie (`fn_consent`, 6 months) that the server also checks. Choosing **No thanks**, or a Global Privacy Control signal, means no collection. Withdrawing consent stops the tracker and clears the analytics cookies.
- Not counted (each can be toggled by a Super Admin except where noted): staff (admins and super admins), test accounts (`*@fixernation-preview.test`, `qa-*@fixernation.org`), known bots, requests from another origin, and a per-instance request flood limit.
- Not built yet: excluding internal IP addresses. That needs a decision on storing a hashed address.

## Settings (Analytics Settings page)

Stored in the existing `Setting` table under `analytics.*`. Values are clamped to safe ranges. Switches that change what is collected or kept (collection, live reporting, retention, exclusions, bot filtering) are Super Admin only. Every change is written to the audit log as `analytics.settings_changed`.
Defaults: collection **off**, live reporting on, check-in every 30 s, active window 90 s, session 30 min, events kept 90 days, visits 395 days, reporting timezone America/New_York, expected visitors per day 30, smallest live place 3.
The "expected visitors per day" figure only decides how long a quiet gap is treated as normal on the health panel (about 144 minutes at 30 a day).

## Health panel

Last event received, last live check-in, visits in 24 hours, browsing now, problems in 24 hours (from `AnalyticsIngestFailure`), and the cleanup job's last run. Freshness is judged against expected traffic.

## Data model

Six new tables (migration `20261223_analytics_foundation`, additive only): `AnalyticsVisitor`, `AnalyticsSession`, `AnalyticsEvent`, `AnalyticsPresence`, `AnalyticsPresenceMinute`, `AnalyticsIngestFailure`. The only link into an existing table is `AnalyticsVisitor.userId` (nullable, set to null if the user is deleted). Event ids come from the browser and are the primary key, so a resent batch cannot count twice.

## Retention

The hourly `analytics-maintenance` job deletes in batches, oldest first: presence older than 24 h, active-minute rows older than 3 h, events past the event retention (90 days), sessions past the session retention (395 days), visitors with no sessions left, failures older than 30 days. It runs even when collection is off.

## Checks that ran

- `tests/unit/analytics-core.test.mjs`, `tests/unit/analytics-tracker.test.mjs` (run with the rest of `tests/unit`).
- `scripts/analytics-checks/` runs `store.ts` against a real throwaway Postgres 16 and the request rules with real signed session tokens (see its README). 22 checks passed on 2026-12-23.
- `npx tsc --noEmit` clean.
- **Not yet run:** a real browser against the Preview deployment, the Playwright suite, the cron job on Preview (Preview disables cron), the admin pages while signed in. The Vercel geo headers have not been seen on this deployment.

## Known changes to existing behavior

- `@heycatch/sdk` and `src/instrumentation-client.ts` are removed, with the HeyCatch CSP entries and the preview stub. The `/:l` short-link redirect stays and now arrives as a tracked source named `heycatch`.
- `posthog-js` is still in `package.json` and still unused.

## Known limitations

- Visitor counts are estimates and only include people who allowed analytics.
- A tab that sleeps longer than the session window starts a new session without its original campaign details.
- The per-instance request limit is best effort on a serverless host.
- Other tabs in the same browser can overwrite the page shown for a live visitor.

## Deployment and rollback

Deploying runs the migration. Collection stays off until a Super Admin turns it on, so a deploy changes nothing for visitors except removing the HeyCatch script. To stop collecting, turn off "Collect analytics" (takes effect within a minute). To roll back the code, redeploy the previous version; the extra tables are unused and can stay. Before enabling: review the privacy and cookie policy text (drafts are kept with the project notes).
