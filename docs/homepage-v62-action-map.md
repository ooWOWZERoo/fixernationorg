# V6.2 homepage action reconciliation

Baseline: `d6a99d1e47de0ee621754ed248fc337e29c8ad4e`. Static route inventory verified; runtime checks pending.

| Control | Production destination |
|---|---|
| Join Fixer Nation | `/join` |
| Discover the Fixer Within ↓ | `#what-is-a-fixer` |
| Explore Issues & Answers ↓ | `#discover` |
| Discover the Fixer within you | `/about` |
| Read today's Morning Boost ↗ | `/morning-boost` |
| Explore Brain Builder | `/tune-your-brain` |
| Discover challenges ↗ | `/challenges` |
| Explore issues ↗ | `/issues` |
| ◎ My Journey Check in, set goals, reflect, build your personal plan and follow your progress. Discover your personal space ↗ | `/account/home` |
| ↗ Guided pathways Explore structured experiences that turn good intentions into meaningful action. Explore pathways ↗ | `/pathways` |
| ▤ Books & insights Discover new ideas and practical perspectives through books, articles and resources. Browse books ↗ | `/books` |
| ? Ask The Fixer Bring a real question to a real person when you're looking for a different perspective. Ask a question ↗ | `/ask-the-fixer` |
| ✚ Professional support Explore the provider network when you need additional qualified assistance. Find a provider ↗ | `/providers` |
| ✳ Events & connections Find opportunities to learn, meet others and share experiences. Explore events ↗ | `/events` |
| ☼ Daily check-in Make time to notice how you're feeling and reflect on your day. Check in ↗ | `/account/checkin` |
| ≡ My Fixer Plan Build a personal plan with useful activities, resources and next steps. Explore your plan ↗ | `/account/my-plan` |
| ✎ My Reflections Keep a private journal and make space for your thoughts. Explore reflections ↗ | `/account/reflections` |
| ▤ Blogs Discover practical perspectives you can apply to everyday life. Explore blogs | `/blog` |
| ▤ Resources library Explore guides and tools that support your personal growth. Explore resources library | `/resources` |
| Find your people ↗ | `/network` |
| Explore community groups | `/network/groups` |
| Read My Story ↗ | `/about` |
| Ask The Fixer ↗ | `/ask-the-fixer` |
| ☼ Positivity, Health & Wellness Network Discover the Fixer within you and develop the daily habits to live the Fixer Life. Explore membership → | `/join` |
| ◎ Fixer Nation Education Help learners discover their inner Fixer early in life and develop the skills to navigate life’s challenges. Visit separate Education website ↗ | `https://fixernationeducation.com/` |
| ▤ Fixer Nation Issues & Answers Short Story Book Series Discover meaningful life lessons through stories that encourage reflection, understanding and personal growth. Explore books → | `/books` |
| Join Fixer Nation ↗ | `/join` |
| Explore your options ↑ | `#discover` |

Issue choice buttons update local React state and map to `/issues`, `/challenges`, `/network`, `/pathways`, `/morning-boost`, `/ask-the-fixer`. Newsletter submits to `/api/public/subscribe` using the existing payload and status handling. Daily Positivity Boost continues to use `getTodaysPositivityBoost` through SSR. Shared `SiteLayout` and release banner remain intact. No demo role switcher, fictional data, demo storage, or demo events are ported.

Existing testimonials and member outcome claims retained as existing source copy, not independently verified; owner should verify before release.
