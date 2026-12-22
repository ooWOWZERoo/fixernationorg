# V6.2 Steps 9C and 9D: member, partner and admin workspaces

Design: approved V6.2. Implemented on development only; data-driven pages, existing IDs and slugs, access rules, server-rendered data, and forms/handlers retained.

| Prototype area | Real existing routes / destination |
|---|---|
| Living the Fixer Life — Home | /dashboard, /account/home, /morning-boost |
| My Journey | /account/home, /account/focus, /account/my-plan, /account/actions, /account/progress, /account/points |
| Check-in and reflections | /account/checkin, /account/reflections |
| Issues & Answers | /issues, /issues/[slug] |
| Challenges & Pathways | /challenges, /challenges/[slug], /pathways, /pathways/[slug], /account/challenges, /account/pathways |
| Mental fitness | /tune-your-brain and each existing game route |
| Fixers Helping Fixers | /network, /network/groups, /network/groups/[slug], /network/members, /network/messages, /network/messages/[id] |
| Account / membership | /account, /account/profile, /account/security, /account/billing, /account/book-orders/[id] |
| Service Provider | /dashboard, /account/business, /account/provider/contacts, /account/provider/campaigns, /account/provider/campaigns/new, /account/provider/campaigns/[id], /providers |
| Brand Ambassador | /dashboard, /account/ambassador, /account/ambassador/materials, /account/referrals, /account/commissions, /ambassadors |
| Affiliate | /dashboard, /account/affiliate, /account/commissions. Referral codes/territory/commissions use actual existing affiliate profile and earnings. Do not expose ambassador-only referral/material pages to affiliates. |
| Admin Command Center | /admin (existing real metrics, operational health, funnel, affiliate map and recent activity; no fabricated MRR or engagement metrics) |
| Member management | /admin/users |
| Applications & onboarding | /admin/applications, /admin/message-templates |
| CRM & contacts | /admin/contacts, /admin/custom-fields, /admin/lists |
| Content Studio | /admin/blog, /admin/resources, /admin/morning-boost, /admin/positivity-boosts, /admin/release-notes |
| Growth Studio | /admin/focus-areas, /admin/issue-topics, /admin/pathways, /admin/challenges, /admin/tune-your-brain/content, /admin/tune-your-brain/badges, /admin/tune-your-brain/users |
| Marketing Studio | /admin/campaigns, /admin/email-templates, /admin/automations, /admin/suppression |
| Community & events | /admin/groups, /admin/events, /admin/loyalty, /admin/contact |
| Ask The Fixer inbox | /admin/questions |
| Partner management | /admin/territories, /admin/territory-requests, /admin/affiliates, /admin/commissions |
| Commerce & memberships | /admin/products, /admin/gift-codes, /admin/memberships, /admin/book-orders |
| Media library | /admin/media |
| System administration | /admin/team, /admin/settings, /admin/blocked-emails |
| Audit & accountability | /admin/audit |
| Analytics & intelligence | /admin#operational-performance (existing conversion, activation, affiliate coverage, recent activity; not an invented reports page) |

Existing create, edit, details, approval, grant, moderation and onboarding pages continue to work through their original routes. Existing provider-only/ambassador-only/affiliate-only role-specific routes remain restricted. The member nav includes the existing /account/actions page. Corrected the recommendation issue fallback from nonexistent /account/issues to /issues. Typography is consistent with V6.2 without replacing operational forms or tables.

## Step 10 release reconciliation
- Build runs the read-only TypeScript source route audit against the pinned 425-entry production baseline only in Preview; candidate dynamic references and unresolved literals are reported, not treated as automatically valid.
- Existing API, middleware, automation, database schema, cron and integration contracts are retained; compare against the pinned baseline and test with isolated fixtures only.
- New browser regression tests cover member/partner workspaces, denied admin access, admin navigation, and persisted theme behavior. Existing test assertions on the visual admin heading were updated; existing behavior suites remain in place.
- Stripe checkout/subscription/webhooks, external production campaign delivery and real scheduler/production slug checks still need independent release approval/evidence. No simulated payment or manufactured production data.

No production merges, releases, service changes, or plan upgrades are authorized by this increment.
