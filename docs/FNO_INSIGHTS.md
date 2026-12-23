# Fixer Nation Insights

First-party website analytics inside the existing admin **Analytics & intelligence** section. This document describes what is built. It is updated each phase.

**Status:** Phase 1 (foundation and real-time) is on the Preview build. Phase 2 (command center and website reporting) is built on branch `insights/phase2`, not yet deployed. Collection ships **off**.

## What Phase 1 includes

- Consent banner and a "Privacy choices" footer link (public site).
- Browser tracker, a collection endpoint, visitor and session handling, and live presence.
- **Real-Time Activity** (`/admin/insights/realtime`) and **Analytics Settings** (`/admin/insights/settings`).
- A **Live visitors** tile on the main admin dashboard.
- An hourly cleanup job (`analytics-maintenance`).
- The third-party HeyCatch SDK is retired (see Known changes).

## What Phase 2 adds

Five reports under the same tab bar, a shared filter bar, comparisons, charts, sortable tables and CSV downloads. Funnels, member engagement, campaign and affiliate performance, and AI are still not built. The tab bar only lists sections that exist.

| Tab | What it shows |
|---|---|
| Overview (`/admin/insights`) | Visitors (new, returning), visits, page views, pages per visit, visit length, engagement time, engaged visits, bounce rate, plus new accounts, newsletter signups, new memberships and membership conversion. Daily chart with an optional comparison line. |
| Audience & Geography | A U.S. map of visitors (or visits, or active affiliates for comparison), a state detail panel, a state table, a "visitors with no active affiliate" list, and countries, devices, browsers, systems, screens, languages, new vs returning, signed in or not. |
| Traffic Acquisition | Channels, source and medium, campaigns, referring websites, landing pages, referral codes seen, promo codes seen (all last touch), and new visitors by first touch. |
| Pages & Behavior | Views, visitors, engagement time, scroll depth, button clicks, downloads, landed here and left from here, field speed measurements (LCP, INP, CLS), common paths, clicks, not-found counts. |

### Filters, dates and comparisons

Dates: Today, Yesterday, Last 7, 30 and 90 days, This month, Last month, Year to date and Custom (up to 800 days). A day means a calendar day in the reporting timezone (Eastern by default), including the 23 and 25 hour days at daylight saving changes. Compare with the previous period of equal length, or the same dates last year, or nothing. Filters: channel, device, new or returning, signed in or not, state, and (under More filters) campaign, source and landing page. Everything is in the address bar, so a view can be bookmarked or shared. Active filters appear as removable chips with a Reset link.

### Where each number comes from

- **Visits, visitors, page views, engagement:** `AnalyticsSession`, one row per visit, kept 395 days by default. Filters apply here.
- **Page, scroll, click, download and speed detail:** `AnalyticsEvent`, kept 90 days by default. A report that reaches back further says where the detail starts.
- **Periods older than the visit records:** `AnalyticsDailySummary` (one row per day, 760 days, built hourly by `analytics-rollup`). It is used only for unfiltered totals and says so. Visitors there are daily totals added up, so a returning visitor can count twice, and the page says so.
- **New accounts, newsletter signups, new memberships:** read directly from `User`, `ContactConsent` (topic NEWSLETTERS, opted in) and `UserMembership` (source STRIPE, status not INCOMPLETE, so free trials are included, gift and manually granted memberships are not). Test accounts and test contacts are left out. These are not split by visit filters, so they are hidden while a filter is on.
- **Membership conversion:** new memberships divided by visitors in the same period, shown as a rough guide only.

### Zero versus not available

A day with no visits after collection began is a real 0. Anything before the first collected visit, any period older than the records we keep, any rate with nothing to divide by, and any comparison period with no data shows "Not available" and is never plotted as zero. The chart leaves gaps. A period with no data at all shows a plain explanation and a link to Analytics Settings.

### Privacy in reports

Places with fewer visits than the minimum (default 3, set in Analytics Settings) are folded into "Other" and never shown alone, and the state map hides them. Locations are approximate visit locations, labelled as such, and are not treated as a member's address or an affiliate's territory. Referral codes shown are traffic, not credit: affiliate attribution and commissions are unchanged and still follow the Affiliates and Commissions records.

### Exports

Every table has a Download CSV button that exports exactly what is shown for the same dates and filters (up to 500 rows per table). Staff only, aggregate tables only, formula-safe cells, and each export is written to the audit log as `analytics.exported`.

### Field speed measurements

LCP (loading), CLS (layout shift) and INP (responsiveness, approximated as the slowest interaction) are measured in real visitors' browsers on the first page of a visit and reported at the 75th percentile. Moving between pages without a reload is not measured. These are field figures from consenting visitors, not lab tests.

### Daily summary job

`analytics-rollup` runs hourly. It refreshes today and yesterday, fills any day since the first visit that has no row, and rebuilds every row when the reporting timezone changes. It never writes a day before collection began. Cleanup (`analytics-maintenance`) also removes summaries older than 760 days.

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
| Cleanup and summary jobs | `analytics-maintenance` and `analytics-rollup` in `src/pages/api/cron.ts`, scheduled in `vercel.json` |
| Reports (Phase 2) | `src/lib/analytics/reports.ts`, `ranges.ts`, `filters.ts`, `rollup.ts`, `exports.ts`, `csv.ts`, `labels.ts`; APIs `/api/admin/insights/report` and `/export`; pages `src/pages/admin/insights/{index,audience,acquisition,pages}.tsx`; shared parts in `src/components/admin/insights/` |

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

Seven tables, all additive: `AnalyticsVisitor`, `AnalyticsSession`, `AnalyticsEvent`, `AnalyticsPresence`, `AnalyticsPresenceMinute`, `AnalyticsIngestFailure` (migration `20261223_analytics_foundation`) and `AnalyticsDailySummary` (migration `20261224_analytics_daily_summary`). The only link into an existing table is `AnalyticsVisitor.userId` (nullable, set to null if the user is deleted). Event ids come from the browser and are the primary key, so a resent batch cannot count twice.

## Retention

The hourly `analytics-maintenance` job deletes in batches, oldest first: presence older than 24 h, active-minute rows older than 3 h, events past the event retention (90 days), sessions past the session retention (395 days), visitors with no sessions left, failures older than 30 days. It runs even when collection is off.

## Checks that ran

- `tests/unit/analytics-*.test.mjs` (core rules, tracker, date ranges and filters, CSV and labels), run with the rest of `tests/unit`.
- `scripts/analytics-checks/` runs `store.ts`, `reports.ts` and `rollup.ts` against a real throwaway Postgres 16 and the request rules with real signed session tokens (see its README). 39 checks passed on 2026-12-23. They cover filters, comparisons, zero versus not available, the daylight saving days, summary-versus-visit reconciliation, business counts leaving out test accounts, page and navigation detail, speed percentiles and small-place folding.
- `npx tsc --noEmit` clean.
- **Not yet run:** the Phase 2 screens in a browser, the Playwright suite, the cron jobs on Preview (Preview disables cron). The Vercel geo headers have not been seen on this deployment. The Phase 2 reports have only been run against synthetic data.

## Known changes to existing behavior

- `@heycatch/sdk` and `src/instrumentation-client.ts` are removed, with the HeyCatch CSP entries and the preview stub. The `/:l` short-link redirect stays and now arrives as a tracked source named `heycatch`.
- `posthog-js` is still in `package.json` and still unused.

## Known limitations

- Filters work on visit records only (about 13 months). Periods older than that show unfiltered daily totals or "Not available".
- Page detail is limited to the event retention (90 days by default). There are no page-level rollups yet; add them if volume or a longer page history is needed.
- The map shows visitors, visits and active affiliates. Registered members, paying members, provider and ambassador applications, and conversion rates by state come with Phase 3 and 4, and county and metro drill-down is not built.
- Funnels, conversions by channel, revenue and cost per acquisition are Phase 3. Member engagement is Phase 4. AI is Phase 5.
- Membership conversion divides new memberships by visitors, so a member who first visited earlier or on another device still counts against this period's visitors.
- Visitors for periods older than the visit records are daily totals added up.
- Visitor counts are estimates and only include people who allowed analytics.
- A tab that sleeps longer than the session window starts a new session without its original campaign details.
- The per-instance request limit is best effort on a serverless host.
- Other tabs in the same browser can overwrite the page shown for a live visitor.

## Deployment and rollback

Deploying runs the migration. Collection stays off until a Super Admin turns it on, so a deploy changes nothing for visitors except removing the HeyCatch script. To stop collecting, turn off "Collect analytics" (takes effect within a minute). To roll back the code, redeploy the previous version; the extra tables are unused and can stay. Before enabling: review the privacy and cookie policy text (drafts are kept with the project notes).
