# FNO Marketplace — Scope & Vision (DRAFT v0.1)

**Status:** Scoping only. No code, no schema, no Stripe changes are authorized by this document.
**Brand name:** **Fixer Market** at `/market` (decided 2026-12-24, D10). "FNO Marketplace" is used in this doc as the generic term.
**Written:** 2026-12-24 (session FNO work 005)

> Governing rules apply: the owner holds all design/release authority; business rules marked
> **DECISION** below are proposals, not facts; financial/consent/admin actions must be auditable;
> all entitlement checks are server-side; Phase N+1 is not built during Phase N.

---

## 1. The idea in one paragraph

Turn fixernation.org from "a site that sells a few books and memberships" into a **trusted
marketplace where FNO's own community — Providers, Ambassadors, Affiliates (and later, vetted
outside businesses) — sell products and services to FNO members and the public**. FNO owns the
storefront, trust layer, payments, tax handling and customer relationship; sellers own their
catalog and fulfillment. FNO earns an **established margin** on every sale, set by configurable
commercial terms. Ambassadors and affiliates earn commission for bringing buyers. The result is
Amazon/Etsy-style mechanics with a Fixer Nation identity: local-first, mission-aligned, curated.

Yes — I understand what you want. Below is that, plus the pieces a world-class store needs that
weren't in the brief.

---

## 2. What already exists (verified in the repo, 2026-12-24)

| Capability | Where | Marketplace use |
|---|---|---|
| `Product` / `Price` / `ProductMedia` / `BookFormat` (types MEMBERSHIP, BOOK, DIGITAL, PHYSICAL) | `prisma/schema.prisma` | Catalog base. **No seller owner field yet** — FNO-owned only. |
| Stripe Checkout, webhook, admin resync | `src/lib/stripe.ts`, `api/webhooks/stripe.ts`, `api/admin/stripe-resync.ts` | Payments rail. Currently a **single merchant** (FNO's account). |
| Multi-line cart, quote, grouped payment, per-line fulfillment | `/cart`, `book-cart-*.ts`, `BookCartCheckout`, `BookOrder` | Proven cart pattern; **books-only and single-seller**. |
| Roles `PROVIDER`, `AMBASSADOR`, `AFFILIATE` + applications + onboarding checklists | `UserRole`, `UserApplication`, `*ApplicationDetail`, `OnboardingRecord` | Seller recruiting pipeline already exists. |
| `ProviderProfile`, `AmbassadorProfile`, `Referral`, `SocialProfile` | schema | Seller identity / storefront seed data. |
| `AffiliateAssignment` (has `stripeConnectId`, payout threshold/cycle, tax/payout onboarding flags) | schema | **Connect and payout groundwork is already modelled.** |
| `PromoCode`, `CommissionRule` (per product type), `CommissionLedger` (PENDING→APPROVED→PAID/REVERSED, pending window, reversal) | schema, `src/lib/commission.ts` | Affiliate/ambassador commission engine to extend, not replace. |
| `Territory`, `TerritoryAssignment` | schema | Local/geographic discovery for service sellers. |
| `GiftCode`, `LoyaltyPoint`, Favorites, `DirectMessage`, `Event`, `AuditLog`, Insights, cron jobs, release notes | schema / admin | Gift cards, rewards, wishlists, buyer↔seller messaging, ticketing, audit trail, analytics, payout jobs. |
| Preview/test-DB pipeline + test-key guard | `scripts/preview-safety.cjs`, docs | Safe place to build and test money flows. |

**Gaps (the actual build):** no seller entity, no per-seller terms, no split payments/Connect
transfers, no multi-seller order model, no inventory/variants/shipping, no tax calculation, no
returns/disputes, no reviews, no seller dashboard, no service booking, no marketplace ledger.

---

## 3. Business model — "established margin and commercial terms"

### 3.1 Two pricing models (support both; each seller/category picks one)

1. **Seller-sets-price + take rate (Amazon/Etsy style).** Seller lists at $50, FNO keeps e.g. 15%,
   seller nets $42.50 minus processing.
2. **Wholesale + FNO markup (retail style).** Seller supplies a base price; FNO adds an
   established margin to set shelf price. Useful for curated/"FNO-branded" goods.

### 3.2 The Commercial Terms engine (the heart of the system)

Terms are **data, not code**, resolved most-specific-wins (same idea as today's `pickRule`):

`Global default → Category → Seller tier → Seller override → Product override → Time-boxed promo`

Each terms record can set:

- Take rate (%) and/or fixed fee per order/line; min/max fee per line
- Price model (1 or 2 above); price floor / MAP (minimum advertised price)
- Who pays payment-processing fees (seller by default — **DECISION**)
- Affiliate/ambassador commission: rate, and **who funds it** (out of FNO's take vs. seller-funded — **DECISION**)
- Member discount: amount and who funds it (**DECISION**)
- **No self-commission (owner rule, 2026-12-24):** a seller who is also on a commission plan earns no commission on sales of their own products (double dipping). Enforced server-side at accrual time; see §6H
- Payout schedule (e.g. N days after delivery), rolling reserve %, new-seller hold
- Return window, restocking fee rules, shipping responsibility, handling-time SLA
- Effective-from / effective-to dates; agreement version it belongs to

**Non-negotiable rule:** every order line stores an **immutable snapshot of the terms that applied**
(rate, fees, funding splits, agreement version). Changing terms later never rewrites history —
this is what keeps the ledger auditable.

### 3.3 Worked example (illustrative numbers only)

Item listed at $50 + $10 shipping. Buyer uses an ambassador's code and a $5 member discount
(FNO-funded). Take rate 15% of list price, ambassador commission 5% of list price (paid from FNO's
take), processing borne by the seller.

| Line | Amount |
|---|---|
| Buyer pays (before tax; tax is collected separately via Stripe Tax) | $50 − $5 discount + $10 shipping = **$55.00** |
| FNO take rate (15% of $50 list) | $7.50 |
| Processing (~2.9% + 30¢ on $55), charged to seller | ≈ $1.90 |
| **Seller net** | $50 + $10 − $7.50 − $1.90 = **$50.60** |
| Ambassador commission (5% of $50) | $2.50 |
| **FNO net** | $7.50 take − $5.00 discount funding − $2.50 commission = **$0.00** |

Takeaway: stacking a member discount and a commission on a 15% take rate leaves FNO with nothing,
which is why "who funds what" (D4) has to be a deliberate decision, not a default.

---

## 4. Money flow & compliance model (biggest architectural decision)

**Recommendation (DECISION D1): Stripe Connect Express, separate charges + transfers, FNO as
marketplace facilitator.**

- Buyer pays FNO once (one checkout, multi-seller cart). After payment, FNO **transfers** each
  seller's net to their connected account on the payout schedule, under a shared `transfer_group`.
- Stripe handles seller KYC/identity, bank details, and (for US Express accounts) tax-form
  collection/filing support — **verify current Stripe terms with counsel/Stripe before relying on it.**
- **Sales tax:** most US states treat the marketplace as the party that collects/remits.
  Use **Stripe Tax** at checkout; plan for registration in states where FNO crosses thresholds.
  *Needs a tax professional.*
- **Refunds/chargebacks:** FNO is the merchant buyers see; policy must define when seller funds are
  clawed back (transfer reversals) and how negative seller balances are recovered.
- Existing `AffiliateAssignment.stripeConnectId` and payout flags show the same account type was
  already anticipated for commission payouts — one Connect identity per person, reused for both.

Alternative (not recommended): FNO as merchant of record buying inventory from vendors — far more
liability, inventory risk, and accounting; only sensible for a small FNO-branded line.

**Marketplace Ledger.** A single append-only ledger (gross, tax, shipping, discount funding,
FNO fee, processing fee, affiliate commission, reserve, refund, clawback, payout) that every
reporting screen reads from, reconciled nightly against Stripe balance transactions via the existing
cron framework. Every ledger write also writes `AuditLog`. Existing `CommissionLedger` becomes a
view/child of this rather than a parallel system.

---

## 5. Who sells what

| Seller type | Natural catalog | Notes |
|---|---|---|
| **Providers** (trades, repair, home/auto/etc.) | Services (fixed-price packages, deposits, bookable consults), parts/kits, digital how-tos | Highest value; needs service-listing type (§7) and trust signals (license/insurance). |
| **Ambassadors** | Merch, local goods, event tickets, curated bundles | Territory-aware; can also *refer* others' goods. |
| **Affiliates** | Their own products/courses/digital goods | Dual role: seller **and** referrer. |
| **FNO itself** | Books, memberships, FNO merch | Stays as the "first-party seller" — `sellerId = null` or an FNO seller record. |
| **Outside businesses (later)** | Anything meeting policy | Behind an application + approval gate. |

A person can hold several roles and one seller account. **Seller status is a capability layered on
a user**, not a new `UserRole` (avoids exploding the role enum and the role-granting-by-price logic).

---

## 6. Capability map (what "world-class" includes)

### A. Seller lifecycle
Application (reuse `UserApplication`) → admin review → **Seller Agreement e-sign (versioned)** →
Stripe Connect onboarding → catalog setup → listing review → go-live. Seller tiers (New → Trusted →
Top), verification badges (identity, license, insurance, background check where applicable),
suspension/probation workflow with audit trail, off-boarding with payout reconciliation.

### B. Catalog & listings
Variants/options, SKUs, inventory with low-stock alerts and oversell protection, shipping profiles
(flat/weight/free-over-X, handling time, ship-from), rich media (reuse `ProductMedia` + Cloudinary),
structured attributes per category, bulk CSV import/export, **listing moderation queue** with
prohibited-items rules, drafts/scheduled publish, SEO fields and `Product` schema.org markup.

### C. Discovery & merchandising
Real search (typo-tolerant, facets), category tree, **territory-aware local discovery** (zip/radius
from `Territory`), seller storefront pages (`/shop/[seller]`), curated collections ("Fixer Picks",
seasonal), member-only perks and pricing, recently viewed, "frequently bought together", wishlists
(extends Favorites), gift guides, structured data for Google Shopping later.

### D. Cart & checkout
Multi-seller cart (extends today's cart), per-seller shipping and tax lines, one payment, promo +
affiliate codes (existing), gift codes, loyalty-point redemption, member pricing, saved addresses,
guest checkout (**DECISION**), Apple/Google Pay via Stripe, abandoned-cart recovery via the
existing campaign/automation engine, Radar fraud rules and velocity limits.

### E. Orders & fulfillment
Parent order → per-seller **sub-orders** → per-line items with status machine
(PAID → ACCEPTED → SHIPPED → DELIVERED → COMPLETED / CANCELED / RETURNED). Seller dashboard to
accept/ship with carrier + tracking; optional label purchase (Shippo/EasyPost — later); SLA clocks
with auto-cancel and seller-score penalties; digital delivery (signed download links, license keys);
buyer order page and notifications (email + push, both already exist).

### F. Services marketplace (differentiator for Providers)
Listing types: **fixed-price package and bookable slot at launch**; request-a-quote and recurring service in M7.
Deposit at booking, balance on completion, funds **held until buyer confirms or auto-release
after N days**, change/cancel/reschedule rules, service-area enforcement by territory, license/
insurance display, in-platform messaging (existing `DirectMessage`), post-job reviews. FNO does
not employ providers; terms must make that explicit (**counsel**).

### G. Trust, safety & disputes
Verified-purchase reviews with moderation and seller replies; buyer–seller messaging with
keep-it-on-platform rules; returns/RMA flow; a **buyer-protection guarantee** (A-to-Z-style) with
admin dispute console; chargeback handling workflow; IP/DMCA takedown; recalled/unsafe-product
process; report-a-listing; seller scorecards (defect rate, late shipment, response time).

### H. Affiliate & ambassador growth layer
Referral links and codes on **any** listing (extends `PromoCode`/`CommissionRule`, adding
seller/category scoping), commission accrual at payment, pending window, **auto-reversal on
refund/return** (the `REVERSED` status already exists), self-referral and seller-self-dealing
blocks (see rule below), per-link analytics, leaderboards, optional **seller-funded bounty on specific listings**.

**No-self-commission rule (owner decision 2026-12-24).** A seller who also holds an ambassador/affiliate
commission plan cannot collect commission on their own products. Proposed enforcement (server-side,
at accrual, auditable): skip accrual when the code owner's user is the seller's owner or a `SellerMember`
of that seller, or shares the same Stripe Connect payout account. Skipped accruals write an audit
entry ("blocked: self-commission") instead of silently vanishing. Their codes still earn normally on
*other* sellers' products. Open sub-questions: whether the block also covers household/related
parties (hard to detect; proposal is team members and shared payout accounts only), and whether the
buyer still gets the code's *discount* when the commission is blocked (proposal: yes, discount is
funded separately; to confirm).

### I. Admin & finance ops
Commercial Terms console with version history, seller scorecards, payout console (hold/release,
batches — existing `payoutBatchId`), dispute/return queue, moderation queue, GMV/take-rate/
cohort dashboards (extend Insights), reconciliation report, tax reports, 1099/statement exports,
full audit log, feature flags per seller and per category.

### J. Seller tools
Dashboard (sales, payouts pending, inventory), downloadable statements, promotions they fund
(coupons/BOGO), bulk edit, performance coaching, announcements, help center.

### K. Platform concerns
Accessibility (WCAG AA — already a site standard), performance/caching at catalog scale (Neon
indexing + search service), rate limiting (exists), PCI scope stays minimal via hosted Stripe
Checkout, privacy (CCPA/consent — consent models exist), data export/deletion, observability
(Sentry), idempotent webhooks, background jobs for payouts/reconciliation.

### L. Mission-flavored differentiators (ideas — all optional, all DECISIONs)
"Made by Fixers" / local-first badges; optional round-up or percent-of-sale to an FNO cause or
community fund; "Fixers Helping Fixers" spotlight; member perks that make FNO membership more
valuable (and give the store a reason to exist beyond price); **Fulfilled by FNO** (later);
subscribe-and-save for consumables; bundles that pair a how-to book with the parts kit and a
provider service call.

---

## 7. Proposed data model (sketch — names are placeholders)

Additive and nullable-first so today's checkout, `BookOrder`, and commissions keep working.

- `Seller` (userId, status, tier, displayName, slug, storefront fields, `stripeConnectAccountId`, agreement version, KYC/payout flags)
- `SellerMember` (team access to one seller account)
- `SellerAgreement` / `SellerAgreementAcceptance` (versioned, e-sign, IP/time, auditable)
- `CommercialTerms` (scope: GLOBAL/CATEGORY/TIER/SELLER/PRODUCT, all §3.2 fields, effective dates, version)
- `Product.sellerId` (nullable; null = FNO first-party), `Product.listingType` (PHYSICAL/DIGITAL/SERVICE/…), `ProductVariant`, `InventoryItem`, `ShippingProfile`, `Category`, `ProductAttribute`
- `MarketOrder` (parent, buyer, Stripe payment ref, tax, totals) → `SubOrder` (per seller, status, shipping, tracking) → `OrderLine` (qty, unit price, **terms snapshot**, fees, commission)
- `Shipment`, `ReturnRequest`, `Dispute`, `Review`, `ReviewReply`, `Report`
- `MarketplaceLedgerEntry`, `Payout`, `SellerReserve`
- `ServiceListing`, `Booking`, `Quote`, `Availability`
- Extensions: `CommissionRule` gains seller/category scope; `PromoCode` gains seller/listing scope.

**Migration stance (DECISION D8):** leave `BookOrder` untouched through M1–M2; new `MarketOrder`
handles marketplace sales; unify and backfill only after the new model is proven.

---

## 8. Delivery phases (each gated by owner approval; none starts without it)

*Re-cut 2026-12-24 after D5 (goods and services launch together). Sizes are relative effort (S/M/L/XL),
not dates. Phase N+1 is never started during Phase N.*

| Phase | Name | Size | Outcome | Exit criteria |
|---|---|---|---|---|
| **M0** | Decisions & groundwork | S | All 12 decisions recorded (done). Stripe Connect enabled in **test mode**; Stripe Tax set up in test mode; seller agreement and buyer terms drafts written (no counsel review, per D12); 5-10 pilot seller candidates named; tax-exempt question answered | Owner sign-off on drafts and pilot list |
| **M1** | Foundation | L | `Seller`, `SellerMember`, versioned agreement e-sign, Connect Express onboarding, Commercial Terms engine (15% default, processing to seller), marketplace ledger + audit entries, no-self-commission guard, admin console for sellers/terms/ledger. Admin-created sellers only; no public pages | Test seller onboards through Connect; ledger reconciles to Stripe test balance transactions; self-commission attempt is blocked and audited |
| **M2** | Catalog & seller portal (goods **and** services) | XL | Goods listings (variants, inventory, shipping profiles); service listings (fixed-price packages, service area from `Territory`, deposit %, cancellation policy); moderation queue; `/market` browse, categories, search, seller storefronts | Pilot seller lists a product and a service; admin approves; both appear on `/market` and are searchable |
| **M3** | Goods checkout & order engine | XL | Multi-seller cart, Stripe Tax, split transfers on a payout schedule, `MarketOrder` → `SubOrder` → `OrderLine` with terms snapshot, seller ship/tracking, notifications, refunds with transfer reversal and commission reversal, affiliate/ambassador commission accrual | Test purchase from two sellers pays each seller, FNO and the referrer correctly; refund claws everything back; replayed webhooks change nothing |
| **M4** | Service booking & deposits | L | Book a package, choose a time, deposit charged at booking, balance on completion, funds held until buyer confirms (or auto-release after N days), reschedule/cancel rules with refund logic, territory match enforced, buyer-seller messaging for the job | A provider completes a booked job end to end in preview; cancellation and no-show paths settle the ledger correctly |
| **M5** | Pilot readiness (trust minimum) | L | Admin returns/dispute console, buyer-protection policy, verified-purchase reviews with moderation, report-a-listing, seller scorecards, license/insurance badges for service sellers, payout holds and new-seller reserves, runbook for refunds and chargebacks | Dispute and chargeback drills pass in preview; owner approves the **pilot launch gate** below |
| **M6** | Pilot (live, real money) | M | 5-10 curated sellers go live behind explicit owner authorization; small real-money smoke tests first; weekly review of ledger vs Stripe, disputes, seller feedback | Pilot success metrics (§10) reviewed; owner decides whether to open applications |
| **M7** | Open & grow | XL | Seller applications open to roles, then outside businesses; request-a-quote and recurring services; collections, seller-funded promos, subscriptions, sponsored placement, product feeds, Fulfilled-by-FNO (each its own gate) | Per-feature gates |

**Services at launch (CONFIRMED by owner 2026-12-24):** to keep "goods and services together" achievable, launch
services as **fixed-price packages with a deposit and scheduled booking**. Request-a-quote and recurring
services move to M7. If you want quotes at launch too, M4 grows by about one size step.

**Pilot launch gate (end of M5, owner sign-off required):**
1. Test-mode end-to-end run passes for goods and for a service booking, including refund and cancellation.
2. Nightly ledger-vs-Stripe reconciliation shows zero variance for the test period.
3. Stripe live-mode Connect and Stripe Tax enabled, and tax registration status in the pilot sellers' ship-to states reviewed (owner's responsibility, since no counsel).
4. Seller agreement and buyer terms published, versioned, and accepted at onboarding/checkout.
5. Rollback plan written: feature flag to hide `/market`, ability to pause payouts, and a rollback target recorded.
6. Each pilot seller finished Connect onboarding and has a verified payout account.

**Build order logic:** goods checkout (M3) comes before service booking (M4) because both reuse the same
order, ledger, payout and refund plumbing; proving that on shipped goods first means services only add
scheduling and deposit holds. Both ship together in the pilot, nothing goes live before M5.

**Delivery mechanics:** build in the **Preview pipeline** (development branch + isolated test DB +
Stripe **test keys**, guarded by `preview-safety.cjs`); follow the fno-requirements → fno-sprint →
fno-test → fno-verify workflow; every release gets numbered steps + exact commands + rollback;
production release only on explicit owner authorization.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Sales-tax / marketplace-facilitator exposure | Stripe Tax from day one; tax advisor in M0; registration tracking |
| Money-transmission or licensing concerns | Use Stripe Connect (Stripe is the regulated party); counsel confirms structure |
| Services liability (injury, bad work, licensing) | Clear "platform, not contractor" terms, license/insurance verification, guarantee limits, counsel |
| Fraud (stolen cards, fake sellers, self-dealing commissions) | Radar, KYC via Connect, payout holds/reserves for new sellers, self-referral blocks |
| Counterfeit/unsafe/prohibited goods | Prohibited-items policy, moderation queue, takedown + recall process |
| Cold-start (few sellers → weak store) | Curated pilot, FNO first-party catalog as anchor, member perks |
| Scope creep into Phase N+1 | Hard phase gates in §8 |
| Commission double-dipping / self-dealing | Server-side no-self-commission rule (§6H), audit entries, payout-account matching |
| Single checkout/webhook path regressions | Additive schema, keep `BookOrder` path untouched, scoped e2e (never full-suite on the live site) |
| Neon connection load from catalog/search | Index plan up front; consider managed search in M2 |
| Brand/mission dilution | Curation and approval rules; "Made by Fixers" positioning |
| **No counsel engaged (D12)** | Owner's call. Areas I would not build on assumptions: sales-tax registration/collection, seller agreement and buyer terms wording, services liability. Build keeps these configurable (terms engine, versioned agreements) so wording can be corrected without code changes. Stripe Tax and Connect reduce, but do not remove, the tax and KYC exposure |
| Nonprofit/tax status interplay (if FNO has or seeks tax-exempt status) | **Ask counsel** before M1 |

---

## 10. Success metrics
GMV, take rate (net of discounts/commission), active sellers, seller activation time, listing-to-
first-sale time, conversion rate, repeat-buyer rate, on-time-ship %, defect/dispute rate, review
average, refund rate, payout accuracy (ledger vs Stripe = 0 variance), affiliate-attributed share
of GMV, member-vs-non-member order value.

---

## 11. Explicit non-goals (for now)
International sales/multi-currency; marketplace-run advertising network; Fulfilled-by-FNO
warehousing; native mobile apps; B2B/wholesale tiers; crypto payments; replacing existing book or
membership checkout.

---

## 12. Decisions needed from the owner

| ID | Decision | My recommendation |
|---|---|---|
| D1 | Money-flow model | **DECIDED 2026-12-24:** Stripe Connect Express, separate charges & transfers, FNO as marketplace facilitator |
| D2 | Pricing model(s) | **DECIDED 2026-12-24:** seller sets price + FNO take rate. Wholesale + markup deferred |
| D3 | Starting take rate & who pays processing fees | **DECIDED 2026-12-24:** 15% flat take rate on list price; sellers pay card-processing fees, deducted from payout. Per-category rates can be layered on later via the terms engine |
| D4 | Who funds affiliate/ambassador commission and member discounts | **DECIDED 2026-12-24:** commission paid out of FNO's take rate; member discounts FNO-funded unless the seller opts in |
| D5 | Launch scope | **DECIDED 2026-12-24 (differs from my recommendation):** goods AND services together at launch. Impact: services work (§6F, M5) moves into the first public release; see §8 (re-cut) |
| D6 | Seller openness | **DECIDED 2026-12-24:** curated pilot of 5-10 hand-picked sellers, applications open later |
| D7 | Fulfillment | **DECIDED 2026-12-24:** sellers ship their own orders; Fulfilled-by-FNO stays a later idea |
| D8 | Order-model strategy | **DECIDED 2026-12-24:** new `MarketOrder`; `BookOrder` untouched until the marketplace is proven |
| D9 | Geography | **DECIDED 2026-12-24:** US only, USD only |
| D10 | Store brand name & URL | **DECIDED 2026-12-24:** brand **Fixer Market**, URL `/market`. "The Bookshelf" stays books-only. Trademark/domain check not done (owner to verify) |
| D11 | Guest checkout | **DECIDED 2026-12-24:** accounts only, no guest checkout at launch |
| D12 | Legal/tax: counsel engaged? tax-exempt status implications? | **DECIDED 2026-12-24 (owner):** not planning to engage counsel. Risk acknowledged, see §9 note. Tax-exempt status question remains unanswered |

**Still open:** none of D1-D12. Unanswered: whether FNO holds or wants tax-exempt status. §8 phase table re-cut for D5 (2026-12-24); service types at launch confirmed (fixed-price packages with deposit).

*This document is a product/engineering scope, not legal or tax advice.*
