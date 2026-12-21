# V6.2 Step 10C: screen-by-screen layout reconciliation

Approved design source: fixernation-redesign-v6.2.html. Existing production route/API and data contracts are retained. The prototype had sample records, fake counts, role-switching, and mock handlers; those are not ported. Where it represented a combined screen, the real application uses a workspace landing view linked to the existing operational page and preserves the original URL.

## Public screens
| Prototype | Implementation route | Layout / functional reconciliation |
|---|---|---|
| Home | / | Approved original home layout (hero, author, actual logo, What Is a Fixer, three-division showcase, real Daily Positivity Boost, newsletter). Unchanged by this pass. |
| Meet the Author | /about | Existing approved portrait / founder letter two-column layout, books and CTA. |
| Issues & Answers | /issues and published issue slugs | Navy left-aligned page introduction, real issue cards and existing issue details. |
| Morning Boost | /morning-boost and published boost slugs | Featured published boost, archive, favorites and original membership gating. |
| Books | /books and product slugs | Real catalog/gallery and membership CTA; no prototype prices. |
| Insights | /blog and published post slugs | Real feature and content cards, favorites and detail. |
| Resources | /resources and published resource slugs | Existing resource cards, download and member access. |
| Growth programs | /challenges, /pathways and detail slugs | Coordinated program tabs and real catalog/enrollment. |
| Providers | /providers | Both pre-existing route source files retain the provider directory and actual filters; duplicate route source remains a known baseline issue rather than deleting a route. |
| Events | /events, /events/[slug] | Real event cards and RSVP flow. |
| Ask The Fixer | /ask-the-fixer | Existing split-page guidance and real submission form. |
| Membership | /join#membership-options | Prototype forest membership purpose panel beside actual member benefits; actual product pricing, referral/promo, book and checkout controls retained. |
| Partner programs | /service-provider#partner-programs | Three program cards link to actual program/applications; existing provider content and onboarding retained. |
| Contact | /contact | Existing real contact form. |
| Sign in | /signin | Real credentials/security/callback; no demo identity selector. |

## Member screens
| Prototype | Implementation |
|---|---|
| My Home | /account/home: persistent left navigation, breadcrumb/profile menu, greeting, real featured Morning Boost, affirmation, recommendation, daily check-in and brain activity |
| My Journey | /account/home?view=journey: real plan completion, focus areas, private reflections, check-in count, program enrollment and loyalty points |
| Daily Check-In | /account/checkin: real five-point mood/energy, journal note, history, save/update; narrow responsive form |
| Focus & Goals | /account/focus: actual managed focus choices and preferences |
| My Fixer Plan | /account/my-plan: existing live plan and action editor |
| My Reflections | /account/reflections: two-column input and actual private reflection history; edit/save/delete unchanged |
| My Progress | /account/progress and /account/points: real progress and recognitions, not illustrative figures |
| Issues & Answers | /issues and /issues/[slug]: same published catalog within member shell when entitled |
| Brain Builder | /tune-your-brain and existing six game routes: live exercises, goals and badges |
| Morning Boost | /morning-boost and /morning-boost/[slug]: real published archive and favorites within member shell when entitled |
| Challenges & Pathways | /account/challenges, /account/pathways, /challenges, /pathways and detail routes |
| FN Network | /network and group/member/message routes: original real feed and moderation |
| Account & membership | /account, /account/profile, /account/security, /account/billing, order routes: account cards and real settings |

The member shell includes the existing contextual account sections, all original navigation destinations, the original public website footer (expandable inside the workspace), profile dropdown, and role-aware tools. Links to public pages preserve the existing public site. Staff who are not members do not receive member-only personal tools by virtue of the shell.

## Partners
| Prototype | Implementation |
|---|---|
| Provider dashboard, profile, contacts, campaigns, directory presence | /dashboard, /account/business, /account/provider/contacts, /account/provider/campaigns, existing create/edit, /account/business?view=directory (own saved data plus public directory link) |
| Ambassador dashboard, profile/territory, referrals, materials, earnings | /dashboard, /account/ambassador, /account/referrals, /account/ambassador/materials, /account/commissions |
| Affiliate dashboard, profile, referrals, materials, earnings | /dashboard, /account/affiliate, /account/affiliate?view=referrals, /account/affiliate?view=materials, /account/commissions. Actual promo-code counts and share links; redemption counts are not represented as a distinct referral history. Existing ambassador-only materials and referral API gates are unchanged. Dedicated downloadable affiliate campaign assets are not available; public resources and assigned active promo links are used instead. |

## Admin
The existing /admin Command Center remains, including needs-you queue, book revenue, application funnel, affiliate coverage, email status and all real workflow links. It gains a real six-month new membership record chart and workspace header. Every prototype workspace has a dedicated real view under the existing authorized /admin route:
| View query | Workspace | Existing operational routes |
|---|---|---|
| members | Member management | users, memberships |
| crm | CRM & contacts | contacts, custom-fields, lists |
| content | Content Studio | blog, morning-boost, resources, positivity-boosts, release-notes, products, media |
| growth | Growth Studio | focus-areas, issue-topics, pathways, challenges, Brain Builder content/badges/users |
| marketing | Marketing Studio | campaigns, email-templates, automations, suppression |
| community | Community & events | groups, events, loyalty, contact |
| questions | Ask The Fixer inbox | questions |
| applications | Applications & onboarding | applications, message-templates |
| partners | Partner management | territories, territory-requests, affiliates, commissions |
| commerce | Commerce & memberships | products, gift-codes, memberships, book-orders |
| media | Media library | media |
| analytics | Analytics & intelligence | real new membership graph and actual metrics; operational-performance anchor and source lists |
| settings | System administration | team, settings, blocked-emails, audit |
| audit | Audit & accountability | audit |

Admin workspace tables use bounded recent records (up to eight per record type) with search/type filters, real record links and existing create actions. They are not a replacement for the original full lists, detail/edit and approval routes, and are not new write APIs. All privileged data loading is after the existing admin server-side authentication gate.

## Verification and known differences
- Existing page route multiset, API files, middleware, Prisma schema, integrations and cron unchanged for this pass.
- Do not claim pixel-perfect parity with the HTML prototype: responsive behavior, real catalog content, original fields, status labels, accessibility, role restrictions and integration controls take priority over sample interactions.
- Browser acceptance of the new workspace implementation and read-only production slug inventory remain independent evidence requirements. Stripe and real communications remain separate release gates.
- Production not modified or promoted.
