# V6.2 Step 9B — public pages and navigation

Scope: development branch, Preview only. Prior approved homepage, author page and actual header/footer logo remain intact. No schema, environment, service, API, pricing or release changes.

| Existing public route | V6.2 presentation |
| --- | --- |
| `/ask-the-fixer` | Asking for Help Is a Fixer Strength. |
| `/become-an-ambassador` | Make positivity contagious. |
| `/become-an-affiliate` | Make positivity contagious. |
| `/become-a-provider` | Even Fixers Need Fixers. |
| `/blog` | New Perspectives. New Possibilities. New Answers. |
| `/books` | Every Story Offers an Opportunity to Grow. |
| `/morning-boost` | Start Every Day With a Fixer Mindset. |
| `/join` | You Are the Fixer. Your journey starts here. |
| `/resources` | Tools for a healthier mind. |
| `/ambassadors` | Fixers Helping Fixers. |
| `/contact` | Let’s connect. |
| `/challenges` | Find your path forward. |
| `/pathways` | Find your path forward. |
| `/events` | Good things grow together. |
| `/providers` | Even Fixers Need Fixers. |
| `/issues` | Life has issues. Let’s find answers. |
| `/service-provider` | Even Fixers Need Fixers. |
| `/brand-ambassador` | Make positivity contagious. |
| `/signin` | Sign in to your account |
| `/providers` (both existing source files) | Provider-specific content/filtering kept; no deletion or redirect |
| `/{books,blog,events,challenges,morning-boost,pathways,issues,resources}/[slug]` | Display typography only; original dynamic titles, slug URLs, metadata, data, membership gates and actions retained |
| `/`, `/about` | Approved 9A unchanged |
| `/trial-landing`, legal and other utility/auth routes | Preserved; not restyled in this increment |

Desktop/mobile navigation exposes the existing routes (including Community, partner information and applications). Footer adds Issues & Answers, Challenges, Pathways and partner program links without removing existing hrefs. Community unread count, existing account/profile/admin role checks and notification bell remain in place. Mobile account menu gains the existing Account Settings route. Dropdowns support keyboard focus. The sign-in form retains the existing credential, MFA and safe callback behavior.

## Verification
- Existing `src/pages` route files: all 425 retained; no API or slug route changes. The pre-existing dual providers page files are intentionally retained for reconciliation; no new redirect or route replacement.
- Static comparison: existing literal/dynamic href, fetch, onClick, onSubmit and export expressions retained in modified pages. No prototype-only destinations, fake integrations or seeded content inserted.
- Added Playwright route/heading and desktop/mobile navigation regressions; existing workflow suites remain unmodified. Run with approved Preview test DB guard and synthetic test accounts only.
- Build/Preview smoke results tracked separately from this source record. Browser interaction suite, paid checkout/webhooks and comprehensive member/admin event validation remain release gates, not claimed complete.
