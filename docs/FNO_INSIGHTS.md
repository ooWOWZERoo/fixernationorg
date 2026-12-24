# Fixer Nation Insights

First-party website analytics inside the existing admin **Analytics & intelligence** section. This document describes what is built. It is updated each phase. Everything unfinished or left out is listed in `docs/FNO_INSIGHTS_BACKLOG.md`.

**Status:** Phase 1 (foundation and real-time) is on the Preview build. Phase 2 (command center and website reporting) is built on branch `insights/phase2`. Phase 3 (conversion and marketing intelligence) is built on branch `insights/phase3`, which sits on top of Phase 2. Phase 4 (member engagement) is built on `insights/phase4`, and Phase 5 (growth insights and the weekly summary) on `insights/phase5`, each on top of the one before. None of it is in production. Collection ships **off**.

## What Phase 1 includes

- Consent banner and a "Privacy choices" footer link (public site).
- Browser tracker, a collection endpoint, visitor and session handling, and live presence.
- **Real-Time Activity** (`/admin/insights/realtime`) and **Analytics Settings** (`/admin/insights/settings`).
- A **Live visitors** tile on the main admin dashboard.
- An hourly cleanup job (`analytics-maintenance`).
- The third-party HeyCatch SDK is retired (see Known changes).

## What Phase 2 adds

Five reports under the same tab bar, a shared filter bar, comparisons, charts, sortable tables and CSV downloads. Member engagement is Phase 4 and growth insights Phase 5. The tab bar only lists sections that exist.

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

## What Phase 3 adds

Two more tabs, plus the server-side recording that feeds them.

| Tab | What it shows |
|---|---|
| Funnels (`/admin/insights/funnels`) | Seven funnels with people at each step, the share from the step before and from the first step, who was lost, comparison with another period, the channel of each visitor's first visit with how many finished, and first-payment revenue where a funnel has a payment step. |
| Campaigns & Affiliates (`/admin/insights/campaigns`) | Conversions by channel, website campaigns (utm_campaign) and promo codes seen; email campaigns sent next to the website visits carrying a matching tag; affiliates and ambassadors with traffic, referral records and commission records side by side. |

### The seven funnels

| Funnel | Unit | Steps |
|---|---|---|
| Visitor to member | visitors | visited, opened the sign-up page, created an account, verified email |
| Membership purchase | visitors | visited, viewed the membership page, started checkout, membership started, first payment collected |
| Newsletter signup | visitors | visited, signed up |
| Provider application | visitors | visited, viewed the provider page, submitted an application |
| Ambassador application | visitors | visited, viewed the ambassador page, submitted an application |
| Event registration | visitors | visited, viewed the events list or an event, registered |
| Member activation | accounts | created an account, verified email, started a Stripe membership, Stripe membership active now |

The first six are website funnels. A visitor counts at a step only after counting at every step before it, in order, inside the selected dates, so a visitor who registered without opening the sign-up page is not counted past step two. They are counted by visitor (a browser), not by event. Filters apply to each visitor's first visit in the dates. The last funnel is counted only from member records, as of today, for accounts created in the dates. It ignores visit filters and is hidden while one is on. Funnel definitions live in `src/lib/analytics/funnels.ts`, so the list is one file to read.

Page steps ("opened the sign-up page") show interest. Result steps are recorded by the server, never the browser.

### How outcomes are recorded

The server writes an event when the real record is created: `registration_completed`, `email_verified`, `newsletter_subscribed`, `checkout_started`, `membership_activated`, `purchase_completed`, `provider_application_submitted`, `ambassador_application_submitted`, `event_registered`, `affiliate_referral_received`. They are written from the same code that creates the account, membership or application (`src/lib/analytics/outcomes.ts`, called through `track-outcome.ts` in the register, verify-email, subscribe, checkout, Stripe webhook, application and RSVP routes). Rules:

- Collection must be on. Staff and test accounts are never recorded. A request from a browser that has not allowed analytics, or that sends a Global Privacy Control signal, is never recorded.
- The event is attached to the visit named by the browser's cookies, or, for a webhook with no browser, to the latest visit of the visitor linked to that account. The link is made once, when the person registers or signs in with analytics allowed. If no visit can be found, nothing is stored.
- The event id is built from the event name and the real record's id, so a repeated Stripe delivery or retried request is stored once.
- `purchase_completed` is the first invoice that collected money for a subscription (the opening invoice, or the first one after a free trial). Renewals are not purchases. It carries the amount and currency only.
- The call never throws and is awaited just before the response, so a failure cannot break a signup, a payment or an application.
- The browser cannot send any of these names. The collection endpoint accepts only the client list in `events.ts`.

Outcomes exist only from the day this phase was deployed with collection on. Earlier days show "Not available" for outcome steps and the page says since when. Event detail is also limited to the event retention, so a long ago period shows only the first step.

### Real records beside tracked counts

Each outcome step shows how many real records exist for the dates (from `User`, `ContactConsent`, `UserMembership`, `UserApplication`, `EventRsvp`) and how many outcome events were recorded. The gap is the people who did not allow analytics or arrived before recording began. The record counts are hidden while a visit filter is on, because records are not tied to visit details.

### Campaigns and affiliates: what each column means

- **Conversions are last touch.** The credit goes to the visit that was open when the account, membership or payment happened. Visits come from `AnalyticsSession`, outcomes from `AnalyticsEvent` joined to that visit.
- **Email campaigns** come from `Campaign` and `CampaignMetric` (channel EMAIL, sent in the dates). Website visits are matched when `utm_campaign` equals the campaign name in lowercase with hyphens. Staff type the tag by hand, so a different tag shows "None seen", and no metric row shows "Not available".
- **Affiliates and ambassadors**: visits come from the code on the link; "Referral records" are rows in `Referral` created in the dates; commission columns are `CommissionLedger` rows created in the dates, US dollars only. A code here is traffic, not credit. Insights reads these tables and changes none of them.
- **Cost per signup and per membership are not available.** No marketing spend is recorded anywhere in Fixer Nation, so Insights does not show a cost, an estimate or a zero.

### Referral link fix

The ambassador dashboard used to show share links as `/join?ref=CODE`. `join.tsx` reads only `promo`, so the code was dropped before registration and no referral record was created. On 2026-12-24 the owner approved changing the dashboard link to `/register?ref=CODE`, which matches `/account/ambassador` and `/account/referrals` and is read correctly. Links copied before the fix still point at `/join` and still lose the code, so ambassadors should re-copy theirs. `join.tsx` itself is unchanged. `attributionWindowDays` is stored but enforced nowhere, so Insights does not imply a window.

## What Phase 4 adds

One tab, **Member Engagement** (`/admin/insights/engagement`), counted from the member records, so it includes every member whether or not they allowed analytics. Visit filters do not apply.

**The definition (owner-approved 2026-12-24, decision D11).**
- **Eligible members:** people with an active or trialing membership (Stripe, gift or manual grant) on the last day of the period.
- **Engaged:** an eligible member who did at least one counted action inside the period. Counted actions: a daily check-in, a completed challenge step or pathway stage, a completed plan action, a post or comment in a group, an event registration, a saved Morning Boost or blog favorite.
- **Member Engagement Rate** = engaged members / eligible members. Not available (never 0%) when nobody was eligible.

The page shows the four numbers with comparison, the rate by week (seven-day buckets from the first day of the period), what members did (members and times, per kind of action), a six-month **cohort table** (members grouped by the month their membership started, and the share who did a counted action in each month since, with the month in progress marked), most viewed content, and favorites saved. CSV for each table.

**What is never read.** Check-ins are counted as who and when only. Mood, energy, notes, reflections, messages, post and comment text, plan titles and issue topics are never selected. `ACTION_SOURCES` in `src/lib/analytics/engagement.ts` lists every column each source reads, and a unit test fails if one is not on the allowed list or if a forbidden column name appears.

**Approximations, stated on the page.** Membership history is not stored, only the current status, so for a past period a member counts as eligible if their membership had started and is still active or trialing, or was cancelled with its paid period reaching the end of that period. Someone whose status changed more than once can be misplaced. Event registrations are counted, not attendance, because attendance is not recorded. Staff and test accounts are left out when the matching settings are on. Content views come from page detail (kept 90 days by default) for visitors who allowed analytics.

## What Phase 5 adds

**Growth Insights** (`/admin/insights/growth`) and an optional **weekly summary email**.

**There is no AI model in it.** The findings are written by fixed rules over the numbers the other Insights pages already produce (`src/lib/analytics/growth-insights.ts`). Each finding is a template with the real figures filled in, so every sentence traces to a number on another page, and no data leaves Fixer Nation. A language model was left out on purpose: the plan allowed one only with an approved vendor (decision D12), and none is approved. If one is approved later it would receive only these already-aggregated findings.

Each finding has the period it describes, the sample behind it, the evidence figures, and a link to the page it came from. An **observation** says what the numbers show. A **data note** says something about how complete the numbers are. Possible reasons are kept apart under "Possible reasons to check (not confirmed)" and are never written as conclusions.

Rules (each stays silent unless enough people stand behind it):
- visitors rose or fell by 20% or more against the comparison period;
- the biggest source of visits;
- which channel turned the most visitors into accounts (only channels with 30 or more visitors, and only when at least two qualify);
- the step where each large funnel loses the most people, and a change in how many finish;
- a data note when under half of the real records for a step can be traced to a tracked visit;
- member engagement moving 5 points or more, and what share of the latest full cohort was active the next month;
- a referral code with 30 or more visits and no referral records, with the known `/join` code-dropping behavior listed as a possible reason.

The limits (30 visitors, 20%, 5 points, 10 members, and the rest) are the only judgment calls. They are shown at the bottom of the page and live in one object, `THRESHOLDS`, so they are easy to change. They were chosen by me as starting points and have not been reviewed by the owner.

**Weekly summary email.** Off until a Super Admin enters at least one address under "Weekly summary email" in Analytics Settings (up to 10), and only while collection is on. The `analytics-weekly-summary` job runs Mondays at 12:00 UTC (7 or 8 in the morning Eastern). It covers the last seven full days in the reporting timezone against the seven before, sends the headline numbers and up to five findings through the existing SMTP mailbox, and remembers the week it covered so a retried run cannot send it twice. A week with zero visits after collection began is still sent. A week before collection began is not. The cron does not run in Preview. The setting is Super Admin only and changes are written to the audit log.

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
| Outcomes and funnels (Phase 3) | `src/lib/analytics/outcomes.ts`, `track-outcome.ts`, `funnels.ts` (definitions and arithmetic), `funnel-queries.ts` (the engine), `campaign-reports.ts`; pages `src/pages/admin/insights/{funnels,campaigns}.tsx`; `report` and `export` APIs gained `funnels` and `campaigns` types |
| Member engagement (Phase 4) | `src/lib/analytics/engagement.ts`; page `src/pages/admin/insights/engagement.tsx`; `report` and `export` APIs gained the `engagement` type |
| Growth insights (Phase 5) | `src/lib/analytics/growth-insights.ts` (rules), `growth-report.ts` (loads the four reports), `weekly-summary.ts` (email and run), cron job in `src/pages/api/cron.ts`, schedule in `vercel.json`; page `src/pages/admin/insights/growth.tsx`; setting `weeklySummaryRecipients` |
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

Defined in `src/lib/analytics/events.ts`. The browser may send: `page_view`, `page_engagement`, `scroll_depth` (25/50/75/100), `cta_click` (elements marked `data-track-cta="name"`), `outbound_click` (host only), `file_download`, `page_not_found`, `client_error` (kind only). Business outcomes (`registration_completed`, `purchase_completed`, `membership_activated` and so on) are written only by the server, from Phase 3 (see above). `checkout_started` is also server-written, so it means a Stripe checkout was really created. Anything not in the registry, or any property not listed for an event, is dropped.

## What is never collected

IP addresses (unless a Super Admin turns on IP recording, see below), full URLs, query strings (only `utm_*`, a valid-looking `ref` code and `promo` code are read), the text of the page, form contents, error messages, the user agent string (only browser, OS and device families are kept), exact screen width (a bucket), exact location (country and state only, plus city when IP recording is on).
Pages that are never tracked: `/admin*`, `/api*`, `/design*`, `/network/messages*`, `/account/checkin`, `/account/reflections`, `/account/focus`, `/invite*`, `/reset-password`, `/forgot-password`, `/verify*`, `/unsubscribe*`. Slugs are kept only for blog, Morning Boost, resources, events, pathways and challenges (never issue topics). The not-found page never records the address that was tried.

## Consent and exclusions

- Nothing is collected until the visitor chooses **Allow analytics**. The choice is a first-party cookie (`fn_consent`, 6 months) that the server also checks. Choosing **No thanks**, or a Global Privacy Control signal, means no collection. Withdrawing consent stops the tracker and clears the analytics cookies.
- Not counted (each can be toggled by a Super Admin except where noted): staff (admins and super admins), test accounts (`*@fixernation-preview.test`, `qa-*@fixernation.org`), known bots, requests from another origin, and a per-instance request flood limit.
- **Internal IP addresses:** a Super Admin can list exact IPv4 or IPv6 addresses (up to 50) in Analytics Settings. Visits from them are skipped. The incoming address is compared in memory and not stored, and the list works even while IP recording is off.

### IP address and city (optional)

- Off by default. A Super Admin turns on **Record IP address and city** in Analytics Settings. Until then nothing about an address is stored.
- When on, each new visit stores the visitor's IP address (`AnalyticsSession.ipAddress`) and city (`city`, from Vercel's `x-vercel-ip-city` header), only for visitors who chose Allow analytics. The visitor row never holds an address. Consent, Global Privacy Control, staff, test-account, bot and excluded-address rules all run first.
- Stored addresses and cities are erased after **Erase stored IP addresses after** days (default 30, 1 to 395) by the hourly `analytics-maintenance` job. The visit record stays.
- Super Admins see them under **Recent visits** on Real-Time Activity (newest 100, loaded on request). Each view is written to the audit log as `analytics.visits_viewed` with the row count, not the addresses. They are not in any report, CSV export or weekly email.
- The privacy page says addresses are kept 30 days. Change the policy if you change the retention setting.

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
- Phase 3: `tests/unit/analytics-funnels.test.mjs` (funnel definitions, ordering and shape, availability rules, consent rules, campaign tags and rates) and `scripts/analytics-checks/funnels.check.mjs` (16 checks against a real Postgres 16: outcome recording and its skips, funnel counts and ordering, channel and revenue breakdowns, unavailable versus zero, comparison, campaign and affiliate rows, exports). The full set was run on 2026-12-24: 250 unit tests and 55 SQL checks passed.
- Phase 4: `tests/unit/analytics-engagement.test.mjs` (privacy guard on every source, eligibility rule, buckets, unavailable versus zero) and `scripts/analytics-checks/engagement.check.mjs` (10 checks against a real Postgres 16: rate, per-action attribution, weekly eligibility, comparison, cohorts, content, favorites, exclusions, exports).
- Phase 5: `tests/unit/analytics-growth.test.mjs` (each rule fires and stays silent at its limit, ordering, summary dates across daylight saving, email escaping, recipient cleaning) and `scripts/analytics-checks/growth.check.mjs` (6 checks against a real Postgres 16: the four reports together, a no-data period, send once per week, off states, one failing recipient). No email was sent anywhere: the checks use a fake sender.
- `npx tsc --noEmit` clean, and a compile-only `next build` with dummy environment values succeeded.
- **Not yet run:** the Phase 2 and Phase 3 screens in a browser, the Playwright suite, the new outcome calls against a real Stripe webhook, the cron jobs on Preview (Preview disables cron). The Vercel geo headers have not been seen on this deployment. The reports have only been run against synthetic data.

## Known changes to existing behavior

- `@heycatch/sdk` and `src/instrumentation-client.ts` are removed, with the HeyCatch CSP entries and the preview stub. The `/:l` short-link redirect stays and now arrives as a tracked source named `heycatch`.
- `posthog-js` is still in `package.json` and still unused.

## Known limitations

- Filters work on visit records only (about 13 months). Periods older than that show unfiltered daily totals or "Not available".
- Page detail is limited to the event retention (90 days by default). There are no page-level rollups yet; add them if volume or a longer page history is needed.
- The map shows visitors, visits and active affiliates. Conversion rates by state and county or metro drill-down are not built.
- Member engagement uses the current membership status, so past periods can be off for members whose status changed more than once. Event attendance is not recorded.
- Growth Insights is rule-based, not AI. Its limits are my starting values and need owner review. The weekly email has not been sent through the real mailbox.
- Funnels follow a visitor only inside the selected dates, so someone who finishes after the end date is not counted as finished. Only visitors who allowed analytics can be followed.
- Revenue is first payments in US dollars only. Renewals, refunds and other currencies are not added in.
- The affiliate application has no funnel yet, and a re-registration for an event after a cancellation is not recorded.
- A membership counts once per account (`membership_activated`), so a member who cancels and returns is not counted again.
- Membership conversion divides new memberships by visitors, so a member who first visited earlier or on another device still counts against this period's visitors.
- Visitors for periods older than the visit records are daily totals added up.
- Visitor counts are estimates and only include people who allowed analytics.
- A tab that sleeps longer than the session window starts a new session without its original campaign details.
- The per-instance request limit is best effort on a serverless host.
- Other tabs in the same browser can overwrite the page shown for a live visitor.

## Deployment and rollback

Deploying runs the migration. Collection stays off until a Super Admin turns it on, so a deploy changes nothing for visitors except removing the HeyCatch script. To stop collecting, turn off "Collect analytics" (takes effect within a minute). To roll back the code, redeploy the previous version; the extra tables are unused and can stay. Before enabling: review the privacy and cookie policy text (drafts are kept with the project notes).
