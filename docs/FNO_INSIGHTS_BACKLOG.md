# Fixer Nation Insights backlog

Everything that is unfinished, deliberately left out, or waiting on a decision after Phases 1 to 5 shipped (2026-12-24). The feature itself is described in `docs/FNO_INSIGHTS.md`. Items are grouped by what is blocking them. Nothing here is started.

Priority: **A** do before turning collection on, **B** do soon after, **C** when there is a reason.

## 1. To do before turning collection on (A)

Collection ships **off**, so the release changes nothing for visitors except removing the third-party HeyCatch script. These are the steps between "deployed" and "collecting".

| # | Item | Notes |
|---|---|---|
| 1.1 | Counsel review of the privacy and cookie policy wording | Applied on 2026-12-24 from the drafts, plus two additions (the member activity counts, and daily totals kept about two years) and two edits to old sentences that no longer fit (see the commit). Still needs the owner's or counsel's review of the retention periods, the account-linking sentence and the member-activity paragraph. The consent banner only appears once collection is on. |
| 1.2 | Look at every Insights page in a browser, signed in as an admin | Nothing has been viewed rendered. Check light and dark mode, a phone width, and the empty states. Pages: Overview, Real-Time Activity, Audience & Geography, Traffic Acquisition, Pages & Behavior, Funnels, Campaigns & Affiliates, Member Engagement, Growth Insights, Analytics Settings. |
| 1.3 | Run the Stripe path once in test mode | The webhook calls (`membership_activated`, `purchase_completed`) and `checkout_started` have only been run against a scratch database with fake input, never against a real Stripe event. Needs Stripe test prices and a webhook secret on Preview (see `docs/preview-isolation.md`). |
| 1.4 | Confirm the first production traffic is sane | After turning collection on: Analytics Settings health panel shows events arriving, no problems in 24 hours, the daily rollup job has run, and the Vercel geo headers produce a state. Geo headers have never been seen on this deployment. |
| 1.5 | Confirm the Vercel plan and traffic baseline | Hourly crons are already in `vercel.json`, so the plan allows them. Still unknown: daily visitors and peak concurrent, which decide whether the 30 second heartbeat and the database writes are comfortable on Neon. Set "Expected visitors per day" in Settings to a real figure. |
| 1.6 | Decide who gets the weekly summary | Off until a Super Admin enters addresses in Analytics Settings. The first real send has never happened through the mailbox. Send to one address first and watch for a mailbox suspension (this site has had five). |

## 2. Testing not yet done (B)

| # | Item | Notes |
|---|---|---|
| 2.1 | Playwright tests for Insights | The plan listed: consent honored, a second tab does not inflate the live count, a hidden tab sends nothing, a visit expires, tracking failure leaves the site working, a non-admin is blocked, existing admin navigation intact. None written. They must run against the Preview and its test database only, scoped to the new spec. |
| 2.2 | Real traffic run of the cron jobs | `analytics-maintenance`, `analytics-rollup` and `analytics-weekly-summary` have never run on a deployment. Preview disables cron. First production runs need watching (CronJob rows and the health panel). |
| 2.3 | Update `docs/FNO_FEATURES.md` and the testing doc | Only `docs/FNO_INSIGHTS.md` was kept current. `FNO_FEATURES.md` is also stale on other things (dated 2026-08-23). `CLAUDE.md` lists two cron jobs and the PostHog and Sentry packages as used, which is no longer accurate. |
| 2.4 | Load check | No test of the collect endpoint under volume. Add one once there is a traffic baseline (1.5). |

## 3. Decisions waiting on the owner

| # | Item | Notes |
|---|---|---|
| 3.1 | AI model layer (D12) | Growth Insights is rule-based on purpose. A model for written summaries or natural-language questions needs an approved vendor, a spend limit, and a rule that it only sees already-aggregated findings. |
| 3.2 | Referral link `/join?ref=` for old links (option 2) | The dashboard link was fixed to `/register?ref=`. Links ambassadors copied before still point at `/join`, which drops the code. Making `/join` carry the code would fix those too, but touches the checkout page. Meanwhile, tell ambassadors to re-copy their link. |
| 3.3 | `attributionWindowDays` | Stored and editable in admin, enforced nowhere. Insights does not imply a window. Decide whether commissions should honor it. Commission-relevant, so not an Insights change. |
| 3.4 | Reporting timezone (D8) | Defaults to America/New_York. Confirm or change in Analytics Settings. |
| 3.5 | Growth Insights limits | Approved as set (30 visitors, 20% change, 5 points, 10 members). Revisit once there is real data. |
| 3.6 | ~~Excluding internal IP addresses~~ | Done: exact-address exclusion list in Analytics Settings, plus optional IP and city recording (see `docs/FNO_INSIGHTS.md`). Ranges (CIDR) are not supported. |
| 3.7 | Whether `TbAnalyticsEvent` folds into the new event store | The Tune Your Brain table has no reader or writer. Decide to drop it or reuse it. |

## 4. Left out of the build on purpose (C)

| # | Item | Why |
|---|---|---|
| 4.1 | Funnel for affiliate applications | The registry has no `affiliate_application_submitted` event and the provider and ambassador funnels were the ones specified. Small to add. |
| 4.2 | Event attendance | Not recorded anywhere. Engagement counts registrations only. Needs a check-in feature first. |
| 4.3 | County and metro map drill-down | State level only. Needs a decision on small-cell rules for smaller places. |
| 4.4 | Conversion rates by state | The map shows visitors, visits and active affiliates. Registrations and memberships by state were not added. |
| 4.5 | Admin-defined funnels (D15) | Funnels are defined in `src/lib/analytics/funnels.ts`. A builder UI would need the `AnalyticsFunnelDefinition` table. |
| 4.6 | Funnel follow-up window | A visitor who finishes after the end of the selected dates is not counted as finished. A configurable window would help for long purchase decisions. |
| 4.7 | Renewals, refunds and other currencies in revenue | Revenue is first payments in US dollars only. |
| 4.8 | Re-registering for an event after cancelling | Not recorded as a new registration, matching how the record count works. |
| 4.9 | A membership counts once per account | A member who cancels and returns is not counted a second time in `membership_activated`. |
| 4.10 | Membership history for engagement | Only the current status is stored, so past periods of Member Engagement are approximate for members whose status changed more than once. A status history table would make it exact. |
| 4.11 | utm_content and utm_term in email links | The email builder adds source, medium and campaign only. Adding the other two completes email attribution. Separate approved change to the email builder. |
| 4.12 | Shared CSV export helper | Each Insights export and the older contacts and applications exports have their own cell helpers. A small refactor would unify them. |
| 4.13 | Page-level rollups | Page and click detail is limited to the event retention (90 days). Add rollups if volume or a longer page history is needed. |
| 4.14 | Presence by device rather than browser | Other tabs in the same browser can overwrite the page shown for a live visitor. |
| 4.15 | Campaign tag matching | Email campaigns match site visits only when `utm_campaign` equals the campaign name in lowercase with hyphens. A campaign-to-tag field would remove the guess. |

## 5. Housekeeping

| # | Item | Notes |
|---|---|---|
| 5.1 | Remove unused packages | `posthog-js` and `@sentry/nextjs` are installed and unused. |
| 5.2 | Per-instance request limit | Best effort on a serverless host. A shared limiter would need the existing `RateLimitEntry` table, with a hashed key rather than a raw address. |
| 5.3 | Tab asleep past the session window | The new session starts without its original campaign details. |
| 5.4 | Heartbeats and Neon compute | Revisit the 30 second heartbeat once real concurrency is known (1.5). |

## 6. Known limits that are not bugs

Visitor counts are browser estimates and only include people who allowed analytics. Outcomes are recorded only from the day this shipped with collection on. Cost per signup is not available because no marketing spend is recorded. A funnel counts visitors in order inside the selected dates.
