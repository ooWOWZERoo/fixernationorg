# Fixer Market M0-M4 build spec (from fno-requirements, 2026-12-24)

Source of truth for sprint ACs. Owner decisions O1-O5 are flagged inside.

# Fixer Market (M0–M4): requirements validation report

Overall verdict: **NEEDS CLARIFICATION on 4 items, none of which blocks the first sprint.** SP-M0a through SP-M2d can start as soon as the orchestrator accepts the architecture calls in section 2. The owner items first bite at SP-M1c (Stripe dashboard steps) and SP-M3a (money defaults).

The source is `docs/FNO_MARKETPLACE_SCOPE.md`. It isn't in the CRM spec docx, so Check 1 ran against the scope doc and the D1–D12 decisions only. Checks 2 to 4 were run against the code and Stripe's docs.

## 0. Findings that change the plan

1. **The Preview build fails on any new route that isn't allowlisted.**
   - `scripts/build.sh` runs `scripts/audit-v62-routes.mjs` in Preview, and that script exits 1 when routes are added that aren't approved.
   - It also runs `node --test tests/unit/*.test.mjs`, so a failing unit test fails the build.
   - Every sprint that adds a page or API route must append those routes to a new `marketRoutes` array in the audit script. The existing `cartRoutes` and `insightsRoutes` arrays are the pattern.
   - New unit tests must follow the `tests/unit/book-cart.test.mjs` pattern: transpile a pure TS file that has no imports. So `money.ts` and the other pure libs must be import-free.

2. **The "cast new models" convention is stale.**
   - The local client already knows `BookCartCheckout` (760 references in `node_modules/.prisma/client/index.d.ts`). `book-cart-fulfillment.ts` uses `tx.bookCartCheckout` and `tx.bookOrder` with no cast.
   - The `BookOrder` casts in `commission.ts` and `webhooks/stripe.ts` date from before the client was regenerated locally. Rule 7 in `.claude/agents/fno-sprint.md` is therefore outdated.
   - Each sprint must run `npx prisma generate` after editing the schema (no DB connection needed) and use typed access. No casts for new models.

3. **Do not add `sellerId` to `Product`. Use a separate `MarketListing` model.** This deviates from the §7 sketch.
   - `src/pages/api/products.ts` returns every active product with no type filter.
   - `admin/products`, `command-search`, `block-data/products` and `admin-workspace-data` also list products.
   - Marketplace rows in `Product` would leak into the public API and admin lists, and into Stripe product sync.
   - A separate model keeps D8's intent (leave existing commerce untouched) and avoids the regression. The cost is a migration bridge for FNO first-party items later (M7).

4. **The webhook has no event-level idempotency.**
   - `src/pages/api/webhooks/stripe.ts` is a monolith that dedupes per branch.
   - Marketplace handling goes in `src/lib/market/webhook.ts`, called from one new `else if (cs.metadata?.marketOrderId)` branch plus new `charge.refunded` and `charge.dispute.created` cases. The diff to the legacy file stays under about 20 lines.
   - Add a `StripeEventLog` table for event-id dedupe (SP-M1d).

5. **Stripe does not reverse transfers on refund for separate charges and transfers.** I verified this in the Stripe Connect docs.
   - `reverse_transfer` is not available, so refunds need explicit `transfers.createReversal`.
   - A reversal only succeeds if the seller's connected balance covers it, so a failed reversal needs a negative-payable path.
   - Always pass `source_transaction` (the charge id) on transfers: it caps the transfer at the charge amount, and the transfer succeeds even if the charge hasn't settled. Sum of transfers ≤ charge amount.
   - Restrict Checkout to `payment_method_types:["card"]`. That avoids async-payment failures that would leave transfers unreversed.

6. **Commission rate source conflict.**
   - §3.2 puts the commission rate in the terms engine. The existing `CommissionRule` (per affiliate, `appliesTo` string, rate stored as a fraction) already holds rates.
   - Proposed default: add `"MARKET"` to the `appliesTo` zod enum in `api/admin/affiliates/[id].ts:49` and to the select in `admin/affiliates/[id].tsx` (~line 509).
   - Marketplace accrual uses only explicit MARKET-scoped rules, never the catch-all. The BOOK path does the same.
   - `CommercialTerms.commissionCapBps` and the funding flag cap the commission and say who funds it.

7. **`CommissionLedger` stores Decimal dollars. The marketplace uses Int cents.**
   - §4 says `CommissionLedger` becomes a child of the marketplace ledger. Do not unify in M0–M4.
   - Marketplace commission is authoritative in the new ledger. A mirror `CommissionLedger` row is written in the same transaction (`sourceType:"MARKET_ORDER_LINE"`, `sourceRef` = line id, amount = cents/100, exact). That keeps the existing admin Commissions page and payout flow working.
   - `CommissionLedger` has no unique constraint on `(sourceType, sourceRef)`. Do not add one. Idempotency lives in the new ledger's unique key.

8. **US-only conflict.** The book cart allows US and CA shipping. The marketplace must use `shipping_address_collection:["US"]`, USD only (D9).

9. **Admin guards.**
   - Use `session.user.adminRole in [ADMIN, SUPER_ADMIN]`, never `role`.
   - `middleware.ts` already gates `/admin/*` and `/api/admin/*` by adminRole, so new admin routes are covered. Still re-check in each handler, as the existing routes do.
   - Seller authz must be based on `SellerMember`, never on `UserRole` PROVIDER/AMBASSADOR (§5: seller is a capability, not a role).

10. **Cron.**
    - `/api/cron` returns 503 in Preview. Production crons come from `vercel.json`, so adding a job there affects production only after a main merge.
    - Every cron job needs an equivalent admin "Run now" button over the same lib function, and that button is how Preview is tested.
    - Register the job in `cron.ts`'s job map. It must no-op when the flag is off.

## 1. Sprint breakdown

**Migrations and naming**
- The latest migration is `20261225_analytics_ip_address`, so new ones must sort after it.
- Use `20261226_market_<sprint>_<desc>`, for example `20261226_market_m1a_sellers_terms`. Alphabetical order of m0/m1a/m1b… matches dependency order.
- They are hand-written SQL, additive, nullable-first, and touch no existing table or enum. Do not alter `ProductType`; `ALTER TYPE ADD VALUE` is awkward inside a migration transaction.
- Add new enums with `CREATE TYPE`.

**Global conventions (G1–G12), referenced by the sprints below**
- **G1.** All money is `Int` cents. Rates are `Int` basis points. Ledger amounts are signed Int. No floats outside display formatting.
- **G2.** Every state change that matters writes `logAction` (`src/lib/audit.ts`). It never contains PII, addresses or tokens. Actor is the session user. System actions use `actorEmail:"system:market"`.
- **G3.** Admin handlers: `adminRole` check. SUPER_ADMIN-only for flag change, terms publish, agreement publish, refund, and payout release/hold.
- **G4.** Seller handlers resolve `SellerMember` server-side on every request. Every query is scoped `where:{id, sellerId}` (IDOR rule). Status must be ACTIVE, and gates apply per sprint.
- **G5.** Public or buyer POST/GET endpoints use `checkRateLimit()`. Suggested limits: 20/min/user for quote and session, 60/min/IP for search.
- **G6.** Every page uses `getServerSideProps` and calls `marketGate()` to return `{notFound:true}` when the flag is off. Every `/api/market/*` returns 404 JSON when off. Admin `/admin/market/*` is always visible to admins, with a banner showing the flag state.
- **G7.** UI follows the ui-wow-standard skill. Tables use `overflow-x-auto`. Forms use `mx-auto max-w-3xl`. Admin has dark mode. Page titles go in `admin-titles.ts`.
- **G8.** Each sprint adds its routes to `marketRoutes` in the audit script, and adds pure unit tests under `tests/unit/market-*.test.mjs`.
- **G9.** Email goes through `sendTransactionalEmail` (SMTP, simulated in Preview), plus an in-app `Notification` via `createNotification`. Test against the Notification rows.
- **G10.** Any Stripe call goes through the gateway (§3). Always pass an `idempotencyKey`, in the form `mkt-<kind>-<id>[-n]`.
- **G11.** No `await` of `enrollInJourneys` or `recordEvent` inside handlers (project rule).
- **G12.** New models carry `createdAt` and `updatedAt`. Money-bearing tables are never hard-deleted.

### SP-M0a: Groundwork (flags, money lib, gateway, route-audit, drafts)

**Verdict: APPROVED.** About 14 files. No Prisma models and no migration.

1. `src/lib/market/flags.ts` reads `Setting` rows:
   - `market.enabled` ("1" means on; a missing row means off).
   - `market.stripeMode` ("simulated" | "test" | "live"; default "simulated" in Preview; "live" needs production, the unlock and a live key).
   - `market.automaticTax`, `market.checkoutEnabled`, `market.bookingEnabled` (all default off).
   - Cache TTL is 30 seconds, with `clearMarketFlagCache()`.
2. `isMarketEnabled()` = `market.enabled==="1"` AND (`VERCEL_ENV!=="production"` OR `process.env.FNO_MARKET_PROD_UNLOCK==="1"`).
   - This is a second lock: a Setting row alone can never expose the market on production.
   - Production also refuses `market.checkoutEnabled` unless `market.automaticTax==="1"`.
3. `marketGate(ctx)` for `getServerSideProps` and `requireMarketApi(req,res)` return 404 when off.
4. `src/pages/market/index.tsx` is a stub: 404 when off, "Fixer Market is being set up" when on. It exists so AC 6 is testable now.
5. `/admin/market` (overview) plus `GET/POST /api/admin/market/flags`.
   - GET is admin.
   - POST is SUPER_ADMIN only, zod-validated against an allowlist of `market.*` keys. It writes `logAction("market.flag.changed")` with old and new values and calls `clearMarketFlagCache`.
   - A readiness panel shows: STRIPE key mode, STRIPE_WEBHOOK_SECRET present (boolean only), Connect enabled, Tax enabled.
   - Do the Connect and Tax probes inside try/catch behind a SUPER_ADMIN "Run checks" button. Report "unknown" if the SDK lacks the call. Never print secrets.
   - Add the "Marketplace" workspace to `admin-workspaces.ts` (and `admin-titles.ts`). Check `admin-workspace-data.ts` for per-key handling.
6. `src/lib/market/money.ts` is pure with no imports. It exports `feeCents`, `allocateLargestRemainder(total, weights)`, `proportionKept(amount, num, den)` and `clampInt`.
   - Rounding rules (full list in section 4).
   - Tests cover rounding at half-cent boundaries, allocation conservation (sum equals total for 1,000 random cases), and refund cumulative-proportion exactness.
7. `src/lib/market/gateway/types.ts` defines `StripeGateway` with: `createConnectAccount`, `createAccountLink`, `retrieveAccount`, `createTransfer`, `createTransferReversal`, `createRefund`, `retrieveCheckoutSession`, `retrievePaymentIntentFees`, `listBalanceTransactions`.
   - `live.ts` wraps `getStripe()`, which already enforces test keys in Preview.
   - `simulated.ts` creates ids prefixed `acct_sim_`, `tr_sim_`, `re_sim_`, `trr_sim_`, deterministic and held in the DB, never in memory.
   - `index.ts` has `getGateway()`.
     - Returns simulated only when `VERCEL_ENV==="preview"` AND `market.stripeMode==="simulated"`. Simulated is never allowed otherwise. This must be asserted in code and unit-tested with a mocked env.
     - Live methods refuse any `*_sim_*` id. Simulated methods refuse any non-sim id.
   - Live Connect failure (`resource_missing` or "signed up for Connect") maps to a typed `ConnectNotEnabledError`.
8. A `src/lib/market/errors.ts` with typed errors, and a `src/lib/market/audit.ts` wrapper (`marketAudit(action, …)`) that enforces the metadata scrub.
9. `scripts/audit-v62-routes.mjs`: add `marketRoutes` with this sprint's routes.
10. `docs/market/SELLER_AGREEMENT_DRAFT.md` and `docs/market/BUYER_TERMS_DRAFT.md`.
    - Skeletons only, built from §3.2 and §6F, each headed "DRAFT, not counsel reviewed" with TODO markers for every number.
    - Do not let fno-sprint invent legal wording. The owner approves the text (the M0 exit criterion).
    - Run the humanize skill on any user-visible copy.
11. Unit tests: money (rounding and allocation), flags (production double-lock, default-off), gateway selection (simulated is impossible when `VERCEL_ENV` is production, a key is live, or the branch is not development).

**Routing:** fno-sprint Sonnet. fno-test Sonnet, with explicit review of the production-lock logic.

### SP-M1a: Seller, document and terms schema, with admin APIs

**Verdict: APPROVED.** About 16 files. Migration `20261226_market_m1a_sellers_terms`.

**Enums**
- `SellerStatus` {DRAFT, ACTIVE, SUSPENDED, CLOSED}
- `SellerTier` {NEW, TRUSTED, TOP}
- `SellerMemberRole` {OWNER, MANAGER, STAFF}
- `MarketDocKind` {SELLER_AGREEMENT, BUYER_TERMS}
- `MarketDocStatus` {DRAFT, PUBLISHED, RETIRED}
- `TermsScope` {GLOBAL, CATEGORY, TIER, SELLER, PRODUCT}
- `FeePayer` {SELLER, PLATFORM}

**Models**
- `Seller`:
  - `id`, `ownerUserId` (FK User, @unique at launch), `displayName`, `slug @unique`, `status`, `tier`
  - `bio?`, `logoUrl?`, `timezone` (IANA, default "America/New_York")
  - `stripeAccountId? @unique`, `stripeDetailsSubmitted` Bool, `stripeTransfersActive` Bool, `stripeRequirementsDue Json?`, `stripeSyncedAt?`, `stripeSimulated` Bool
  - `agreementAcceptedVersion?`, `suspendedAt?`, `suspendedReason?`, `createdByAdminId`
  - Indexes: `[status]`, `[ownerUserId]`.
- `SellerMember`:
  - `id`, `sellerId`, `userId`, `role`
  - `@@unique([sellerId,userId])`, `@@index([userId])`
- `MarketDocument`:
  - `id`, `kind`, `version`, `title`, `body @db.Text`, `bodyHash`, `status`, `publishedAt?`, `createdBy`
  - `@@unique([kind,version])`
  - Once PUBLISHED, `body` is never edited. A new version is created instead.
- `MarketDocumentAcceptance`:
  - `id`, `documentId`, `userId`, `sellerId?`, `orderId?`, `typedName?`, `ip?`, `userAgent?`, `bodyHash`, `acceptedAt`
  - `@@unique([documentId,userId,sellerId])`; `orderId` is added as a column here and wired in M3a.
- `CommercialTerms`:
  - `id`, `scope`, `scopeRef?`, `version Int`
  - `takeRateBps Int?`, `fixedFeeCents Int?`, `minFeeCents Int?`, `maxFeeCents Int?`
  - `processingPaidBy FeePayer?`, `commissionCapBps Int?`, `commissionFundedBy FeePayer?`, `memberDiscountFundedBy FeePayer?`
  - `returnWindowDays Int?`, `payoutDelayDays Int?`
  - `reserveBps Int?` (stored but NOT applied in M0–M4; reserves are M5), `holdDaysNewSeller Int?` (same: unused)
  - `effectiveFrom`, `effectiveTo?`, `agreementVersion?`, `note?`, `createdBy`
  - `@@index([scope,scopeRef,effectiveFrom])`
  - Rows are immutable after creation except `effectiveTo`. An edit means a new row with version+1, and the old row's `effectiveTo` is set in the same transaction.

**Libs and routes**
1. `src/lib/market/terms.ts`:
   - `resolveTerms({scopeChain, at})` is a pure field-level cascade. Order is GLOBAL → CATEGORY → TIER → SELLER → PRODUCT; a null field inherits.
   - It returns `{terms, sources:[{id,version}]}`.
   - Hard fallback if no GLOBAL row exists: throw. Never default silently.
   - Unit tests cover precedence, effective dates and null inheritance.
2. `src/lib/market/seller-access.ts`: `requireSellerMember(req,res,minRole?)`, `isSellerSelf(userId, sellerId)` (used by the self-commission guard).
3. Admin API (G3 applies):
   - `/api/admin/market/sellers` (GET, POST) and `/[id]` (GET, PATCH incl. suspend and reinstate)
   - `/api/admin/market/sellers/[id]/members`
   - `/api/admin/market/documents` (GET, POST draft) and `/[id]/publish` (SUPER_ADMIN)
   - `/api/admin/market/terms` (GET, POST new version, SUPER_ADMIN) and `/api/admin/market/terms/resolve?sellerId=` (preview of the resolved terms)
4. Creating a seller requires an existing user, and validates the slug (lowercase, reserved words blocked: admin, cart, api).
5. Audit events: `market.seller.created|updated|suspended|reinstated`, `market.seller.member_added|removed`, `market.document.drafted|published`, `market.terms.created|superseded`.
6. Seed (`scripts/seed-test-db.cjs`, idempotent, stable ids): `seller1@` and `seller2@fixernation-preview.test`, a published DRAFT-labelled test agreement, and a GLOBAL terms row (takeRateBps 1500, processingPaidBy SELLER, commissionFundedBy PLATFORM, memberDiscountFundedBy PLATFORM).
   - Do not seed from the app. Production gets the GLOBAL row only via the admin console.

**Routing:** fno-sprint Opus (5+ new models, money-adjacent). fno-test Sonnet.

### SP-M1b: Admin console (sellers, agreements, terms)

**Verdict: APPROVED.** About 12 files. Depends on M1a. No migration.

1. Pages: `/admin/market/sellers` (list: search, status filter, `overflow-x-auto`) and `/[id]` (profile, members, status actions, resolved-terms panel, audit timeline).
2. `/admin/market/documents` and `/admin/market/terms`, with version history, a diff of the current version against the previous one, a "publish" confirmation, and a "DRAFT, not counsel reviewed" badge on any document with that flag.
3. Nav entries in the Marketplace workspace. Command-search (Cmd+K) and page-title entries.
4. Empty states, loading states, an accessible table. Dark mode checked.
5. e2e `tests/e2e/market-admin.spec.ts`, scoped: admin sees the pages, a non-admin gets redirected, a flag-off state is shown.

**Routing:** Sonnet / Sonnet.

### SP-M1c: Connect onboarding, agreement e-sign, seller portal shell

**Verdict: NEEDS CLARIFICATION (owner Stripe steps, O1).** It is buildable and testable in `simulated` mode without them. About 15 files. No migration (columns exist from M1a).

1. `POST /api/market/seller/connect/start`:
   - Seller OWNER only; the seller must be ACTIVE or DRAFT.
   - It calls `gateway.createConnectAccount({type:"express", country:"US", capabilities:{transfers:{requested:true}}, metadata:{sellerId}})`, idempotency key `mkt-acct-<sellerId>`, and stores the id.
   - It sets `settings.payouts.debit_negative_balances=true` and writes `market.connect.account_created`.
   - It then returns an account-link URL. Refresh and return URLs are on `/account/seller/connect/(return|refresh)` using `siteOrigin()`.
2. `GET /api/market/seller/connect/status` (and the return page) call `retrieveAccount` and write `stripeDetailsSubmitted`, `stripeTransfersActive` and `stripeRequirementsDue`. Do **not** depend on `account.updated` webhooks. Polling on return plus an admin "Refresh from Stripe" button avoids needing a second Connect webhook secret.
3. Agreement e-sign:
   - `/account/seller/agreement` shows the latest PUBLISHED SELLER_AGREEMENT, with a typed-name field and a checkbox.
   - The POST stores `MarketDocumentAcceptance` with `bodyHash`, ip and userAgent, and sets `Seller.agreementAcceptedVersion`.
   - A new published version invalidates acceptance for go-live (the gate in M2b), not for existing orders.
4. `/account/seller` is a dashboard shell: onboarding checklist (agreement, Connect, ready to list), status chips, a placeholder for sales. Gate: SellerMember and `isMarketEnabled()`.
5. Nav: `AccountNav` shows "Seller" only for SellerMember users and only when the market is on. It must not use `role`. Update the `account-nav.ts` tests.
6. A simulated onboarding button, available only when `getGateway()` is simulated: `acct_sim_*`, details submitted, transfers active, with `market.simulated.onboarding` audited and a visible SIMULATED badge in every UI that shows the seller.
7. Admin-side: a "Refresh from Stripe" action and a read-only Connect status block on the seller detail page.
8. Rate limit and CSRF-safe POSTs (existing session pattern).
9. e2e (scoped): seller completes agreement and simulated onboarding; a non-member gets a 404.

**Routing:** Opus / Opus (security-sensitive and external API) for fno-sprint; fno-test Sonnet.

### SP-M1d: Ledger, event log, commission guard

**Verdict: APPROVED, with one flagged scope trim.** About 18 files. Migration `20261226_market_m1d_ledger`. This is the highest-risk part of M1.

The M1 exit criterion "ledger reconciles to Stripe test balance transactions" can't be demonstrated without real charges. So M1d ships the reconcile function and an admin report, tested with fakes. True reconciliation is demonstrated in SP-M3d. This needs owner acknowledgement (O4).

**Models**
- `MarketLedgerEntry`:
  - `id`, `journalId`, `idempotencyKey @unique`
  - `account` enum `LedgerAccount` {PLATFORM_CASH, SELLER_PAYABLE, PLATFORM_REVENUE, COMMISSION_PAYABLE, TAX_PAYABLE, PROCESSING_EXPENSE, DISCOUNT_EXPENSE, REFUND_CLEARING, PAYOUT_CLEARING}
  - `amountCents Int` (signed), `currency` default "usd"
  - `sellerId?`, `affiliateId?`, `orderId?`, `subOrderId?`, `lineId?`
  - `type` enum `LedgerEntryType`, `stripeRef?`, `simulated Bool`, `memo?`, `createdAt`
  - Indexes: `[journalId]`, `[sellerId,createdAt]`, `[orderId]`, `[account,createdAt]`
  - Plain `String?` for `orderId`, `subOrderId` and `lineId`. The FKs are added in the M3 migration so M1d doesn't depend on tables that don't exist yet.
- `StripeEventLog`: `id @id` is the Stripe event id, `type`, `status` {PROCESSING, DONE, FAILED}, `receivedAt`, `processedAt?`, `error?`.

**Acceptance criteria**
1. The migration adds a Postgres BEFORE UPDATE OR DELETE trigger on `MarketLedgerEntry` that raises an exception. Append-only is enforced by the DB, not just the app.
   - A note in the test and seed docs says e2e teardown must never delete ledger rows.
   - Corrections are compensating journals.
2. `src/lib/market/ledger.ts` has `postJournal({journalId, entries, idempotencyKey…})`:
   - Verifies Σ amountCents = 0 and all values are safe integers, inside a transaction.
   - Replays are no-ops. On unique violation it returns the existing journal.
   - It writes one `AuditLog` row per journal (`market.ledger.posted`, metadata: journalId, entry count, total debit). One row per journal rather than per entry is the proposed reading of §4 "every ledger write also writes AuditLog".
3. `evaluateCommission` is pure (no imports), and takes: `affiliateUserId`, `affiliateStripeConnectId`, `buyerUserId`, `seller {ownerUserId, memberUserIds, stripeAccountId}`, `rule {rateBps}`, `feeCents`, `listCents`, `terms {commissionCapBps}`. It returns `{allowed, commissionCents, blockedReason}`.
   - Block reasons: `SELLER_OWNER`, `SELLER_MEMBER`, `SHARED_PAYOUT_ACCOUNT` (case-insensitive compare of `Seller.stripeAccountId` with `AffiliateAssignment.stripeConnectId`), `SELF_REFERRAL` (buyer = code owner), `NO_RULE`, `RULE_NOT_PERCENTAGE`.
   - `commissionCents = min(floor(listCents × rateBps / 10000), feeCents, cap)`.
   - Unit tests cover each block reason, the cap, and all-allowed.
4. The DB wrapper `loadCommissionContext` loads the seller members, `AffiliateAssignment` (status ACTIVE) and the MARKET-scoped `CommissionRule` (type PERCENTAGE only).
5. `accrueLineCommission` runs inside the order-finalize transaction:
   - If blocked, it writes `market.commission.blocked` with the reason only, and no ledger row. The buyer keeps the discount (the spec's proposal).
   - If allowed, it posts the journal PLATFORM_REVENUE → COMMISSION_PAYABLE, writes the mirror `CommissionLedger` row (`PENDING` with `pendingUntil` = now + rule `pendingDays`, otherwise APPROVED), and writes `market.commission.accrued`.
6. Add `"MARKET"` to the `appliesTo` enum and the admin select. Keep the "catch-all excludes MARKET" semantic and update the helper text there.
7. `StripeEventLog` helpers: `claimEvent(id,type)` returns `new|already_done|retry`. A replay of a DONE event is a no-op returning 200. FAILED or stale PROCESSING (older than 5 min) is retryable.
8. `src/lib/market/reconcile.ts`: `reconcileLedger({from,to})` compares the ledger to gateway `listBalanceTransactions` and transfers by `transfer_group`. It reports variance by journal and skips `simulated` entries while reporting their count.
   - `/admin/market/ledger` shows a read-only paged entries list, a journal view, and a reconcile report. SUPER_ADMIN may run a reconcile.
9. Admin "commission self-check" tool: input a code and a seller → shows the allow or block result and writes the audit entry. This demonstrates the M1 exit criterion "self-commission attempt is blocked and audited" with no orders.
10. Unit tests for the journal balance check, idempotent replay, and the event-log state machine.

**Routing:** Opus / Opus.

### SP-M1e: Seller invitations, test sellers and onboarding checklist

Added at the owner's request on 2026-12-24, so anyone can be onboarded as a seller without a developer. Migration `20261227_market_m1e_invites`.

1. An admin invites by email from `/admin/market/sellers`. Someone with an account becomes a DRAFT seller at once. Anyone else gets a link that lasts 14 days. Only the token's hash is stored, and the admin sees the link once.
2. Accepting creates the account, the DRAFT seller and the OWNER row in one transaction. The new account has no password; the person sets it on the existing `/reset-password` page.
3. The link only works for the invited email. If that email has an account, its owner signs in first.
4. **The accept page ignores the marketplace switch.** A tester with a valid link is never locked out while the marketplace is off. `/account/seller` still follows the switch, so with it off they land on `/dashboard`, and the accept page says the marketplace isn't open yet.
5. `Seller.isTest` marks test sellers. Money reports must leave them out with `isRealSeller` (`seller-rules.ts`). It can't change once the seller has a ledger entry.
6. The checklist (`checklist.ts`) is shared by `/account/seller` and the admin seller page.
7. Audit events: `market.seller.invited|invite_resent|invite_revoked|invite_accepted`.

### SP-M2a: Catalog schema and libs

**Verdict: APPROVED.** About 14 files. Migration `20261226_market_m2a_catalog`.

**Enums**
- `ListingType` {GOODS_PHYSICAL, GOODS_DIGITAL, SERVICE}
- `ListingStatus` {DRAFT, PENDING_REVIEW, APPROVED, REJECTED, UNPUBLISHED}

**Models**
- `MarketCategory`: `id`, `slug @unique`, `name`, `parentId?`, `sortOrder`, `active`, `taxCode?` (default for Stripe Tax).
- `MarketListing`:
  - `id`, `sellerId`, `type`, `status`, `title`, `slug @unique`, `description @db.Text`, `categoryId`, `taxCode?`
  - `priceCents Int` (base; variants may override), `currency` default "usd"
  - `handlingDays Int?`, `shippingProfileId?`
  - `reviewedBy?`, `reviewedAt?`, `rejectionReason?`, `publishedAt?`
  - Indexes: `[status,categoryId]`, `[sellerId,status]`, `[slug]`
- `MarketListingVariant`:
  - `id`, `listingId`, `sku?`, `label`, `priceCents?`
  - `stockQty Int?` (null means unlimited, and is required null for services and digital goods), `reservedQty Int @default(0)`, `active`
  - Check constraint: `reservedQty >= 0`. Application constraint: `stockQty - reservedQty >= 0`.
  - Every goods listing has at least one variant, defaulting to "Default".
- `MarketListingMedia`: `id`, `listingId`, `kind` (reuses `ProductMediaKind`), `url`, `sortOrder`.
- `ShippingProfile`: `id`, `sellerId`, `name`, `flatRateCents Int`, `freeOverCents Int?`, `handlingDays`, `shipFromZip`.
- `ServiceListingDetail` (1:1 with `MarketListing`):
  - `durationMinutes`, `depositBps Int` (0–10000), `cancelFreeHours Int?`, `cancelPolicyNote?`
  - `leadTimeHours`, `licenseNote?`, `insuranceNote?`
  - `serviceAreaNote?`
- `MarketListingTerritory` (service area): `listingId`, `territoryId`, `@@unique([listingId,territoryId])`.

**Acceptance criteria**
1. A listing state machine, pure and unit-tested: DRAFT → PENDING_REVIEW → APPROVED | REJECTED → (edit) DRAFT; APPROVED ↔ UNPUBLISHED. Editing material fields (title, price, description, media, type) on an APPROVED listing returns it to PENDING_REVIEW.
2. Validation (zod): price between 100 and 1,000,000 cents; title up to 120 characters; media URLs must be https. In Preview, accept only the existing Cloudinary public-asset host, because direct uploads are disabled there.
3. Slug generation and uniqueness helpers.
4. `searchListings({q, categoryId, type, sellerId, page})` using Prisma `contains` with `mode:"insensitive"`, status APPROVED only, seller ACTIVE only, page size capped at 24.
   - No pg_trgm in this phase. Typo-tolerant search is deferred and flagged as O-minor.
5. `serviceAreaMatches(listing, {state, city, zip})` pure function: matches on Territory zip, then city+state, then county+state, then state-wide scope. It reads the existing `Territory` fields and does not call any geocoder. Check `src/lib/territories.ts` and `us-geo.ts` for reusable helpers.
6. Seed: two categories and two sample listings (one goods, one service) in the test seed only.

**Routing:** Opus / Sonnet.

### SP-M2b: Seller portal listing management

**Verdict: APPROVED.** About 22 files. No migration.

1. Pages: `/account/seller/listings` (list), `/new`, `/[id]` (edit with variants and media), `/account/seller/shipping` (profiles).
2. API under `/api/market/seller/*`: listings CRUD, `submit` (to PENDING_REVIEW), `unpublish`, variants, shipping profiles, media.
3. Go-live gate on submit, checked server-side every time:
   - Seller ACTIVE.
   - Latest agreement accepted.
   - Connect details submitted and transfers active (or simulated).
   - For SERVICE: at least one service-area territory and a deposit between 0 and 100%.
4. Editing is allowed only for DRAFT, REJECTED and UNPUBLISHED. An edit to an APPROVED listing follows rule 1 above.
5. Stock edits are atomic: `UPDATE … SET stockQty = $n WHERE reservedQty <= $n`.
6. Listing and variant limits per seller: 200 listings, 20 variants per listing.
7. Image input is a URL field in Preview (uploads are disabled there). The UI says so when uploads are unavailable.
8. Humanized copy for empty states, errors and help text.
9. e2e (scoped): a seller creates a goods listing and a service listing and submits both.

**Routing:** Sonnet / Sonnet.

### SP-M2c: Moderation queue and category admin

**Verdict: APPROVED.** About 12 files. No migration.

1. `/admin/market/moderation`: queue of PENDING_REVIEW with a preview, approve and reject (reason required), and a bulk-safe single-item flow.
2. Prohibited-items checklist shown on review, stored as `rejectionReason` text. A banned-keyword helper is advisory only (the admin decides).
3. `/admin/market/categories`: CRUD and ordering.
4. Audit events: `market.listing.approved|rejected|unpublished`.
5. Notification to the seller on decision (G9).
6. An admin can force-unpublish any listing, and suspending a seller hides all that seller's listings from search (query-time filter, no data change).

**Routing:** Sonnet / Sonnet.

### SP-M2d: Public storefront

**Verdict: APPROVED.** About 16 files. No migration.

1. `/market` replaces the M0 stub: featured categories, newest approved listings, search box.
2. `/market/c/[slug]`, `/market/l/[slug]` (listing detail), `/market/s/[slug]` (seller storefront), `/api/market/search`.
3. All of them 404 when the flag is off (G6). Listing detail 404s unless the listing is APPROVED and the seller is ACTIVE.
4. For SERVICE listings the "Book" button is hidden or disabled with "Booking opens soon" until `market.bookingEnabled`. Goods "Add to cart" is hidden until `market.checkoutEnabled` (M3a).
5. SEO: `<title>` and description, `noindex` while the market flag is not on in production, schema.org `Product` / `Service` JSON-LD. Keep market URLs out of `sitemap.xml.tsx` until launch.
6. Accessibility: WCAG AA, with image alt text, keyboard-reachable filters and visible focus.
7. Data never exposed: seller email, Stripe ids, terms, `reservedQty`.
8. Rate limit on the search API (G5). Server-side page size cap.
9. No site header link in M0–M4, so `SiteHeader` stays untouched. A header link is an M5 item.
10. e2e (scoped): the pilot listings appear in browse and search, and an unapproved one does not.

**Routing:** Sonnet / Sonnet.

### SP-M3a: Order schema, cart, quote, checkout session

**Verdict: NEEDS CLARIFICATION (O2: money defaults).** About 24 files, which is the ceiling. Migration `20261227_market_m3a_orders`. It can be written to the proposed defaults and flagged.

**Enums**
- `MarketOrderStatus` {PENDING, PAID, CANCELED, EXPIRED, REFUNDED, PARTIALLY_REFUNDED}
- `SubOrderStatus` {PENDING, PAID, ACCEPTED, SHIPPED, DELIVERED, COMPLETED, CANCELED, REFUNDED}

**Models**
- `MarketOrder`:
  - `id`, `buyerId`, `status`, `currency`
  - `subtotalCents`, `shippingCents`, `discountCents`, `taxCents`, `totalCents`
  - `taxCalculated Bool`, `simulated Bool`
  - `stripeCheckoutSessionId? @unique`, `stripePaymentIntentId?`, `stripeChargeId?`, `transferGroup @unique`
  - `promoCode?`, `promoAffiliateId?`, `buyerTermsVersion?`
  - `shippingAddress Json?`, `paidAt?`, `expiresAt`
- `MarketSubOrder`:
  - `id`, `orderId`, `sellerId`, `status`
  - `itemsCents`, `shippingCents`, `discountCents`, `taxCents`
  - `platformFeeCents`, `processingFeeCents`, `commissionCents`, `sellerNetCents`
  - Fulfillment and payout columns: `acceptedAt?`, `shippedAt?`, `carrier?`, `trackingNumber?`, `deliveredAt?`, `completedAt?`, `payoutEligibleAt?`, `payoutHold Bool`
  - Transfer record columns used by M3d: `transferredCents Int @default(0)`, `stripeTransferId?`
- `MarketOrderLine`:
  - `id`, `subOrderId`, `listingId`, `variantId?`, `titleSnapshot`, `skuSnapshot?`, `type`, `quantity`, `unitPriceCents`, `grossCents`
  - `discountCents`, `taxCents`, `platformFeeCents`, `processingFeeCents`, `commissionCents`, `commissionAffiliateId?`, `commissionBlockedReason?`, `refundedCents Int @default(0)`
  - `termsSnapshot Json`, `termsHash` (sha256 of the canonical JSON)

**Acceptance criteria**
1. Pure `src/lib/market/pricing.ts` (no imports): `priceCart({lines, terms-per-line})` returns per-line `grossCents`, `platformFeeCents` and per-sub-order shipping.
   - Fee base is list price × quantity, excluding shipping and before FNO-funded discounts. It follows the §3.3 worked example.
   - Apply min and max fee per line, then the fixed fee per sub-order.
   - The Stripe Tax and promo allocations come from Stripe's per-line amounts at finalize, not from our own computation.
   - Test with the §3.3 worked example: $50 list at 15% = $7.50 fee.
2. `quoteMarketCart` (server, authoritative): loads variants, listings and sellers; rejects if the listing isn't APPROVED, the seller isn't ACTIVE and eligible, the variant is inactive or out of stock, mixed currency, a service line (M4), or a digital-goods line. Max 20 lines, quantity 1–20, ids only from the client (follow `normalizeCartItems`).
3. Cart client at `/market/cart` uses its own localStorage key. Do not touch `book-cart-*.ts` or `/cart`.
4. `POST /api/market/checkout/session` (login required, rate limited, `market.checkoutEnabled`):
   - Creates the `MarketOrder` (PENDING, `expiresAt` = now + 30 min), sub-orders and lines. Each line gets its `termsSnapshot` and hash, from `resolveTerms` for that seller and listing at that moment.
   - Reserves stock atomically (`UPDATE … SET reservedQty = reservedQty + n WHERE stockQty IS NULL OR stockQty - reservedQty >= n`; zero rows updated means 409).
   - Calls `stripe.checkout.sessions.create` with `mode:"payment"`, `payment_method_types:["card"]`, `shipping_address_collection:{allowed_countries:["US"]}`, `expires_at` = 30 minutes (Stripe's minimum), inline `price_data` lines with `tax_behavior:"exclusive"` and `product_data.tax_code`.
   - Shipping is one extra line per seller, so Stripe Tax and discounts allocate to it per seller.
   - `payment_intent_data.transfer_group = order.transferGroup`. Metadata: `marketOrderId`, `userId`, promo fields.
   - `automatic_tax:{enabled:true}` only when `market.automaticTax==="1"`.
   - Idempotency key `mkt-checkout-<orderId>`.
5. Promo codes reuse `validatePromoCode` and the coupon (`discounts:[{coupon}]`). Discount is FNO-funded (D4).
6. Buyer terms acceptance: the checkout page shows the latest PUBLISHED BUYER_TERMS with a required checkbox. The server stores `buyerTermsVersion` and a `MarketDocumentAcceptance` row. A draft-labelled document is allowed in Preview and refused on production (an assertion in the flag-enable path).
7. `releaseExpiredReservations()`: restores reserved stock for PENDING orders past `expiresAt`. It is called lazily at the start of every checkout create and by an admin button, because Preview can't deliver expiry webhooks without the secret.
8. D11: login required. No guest checkout.
9. Unit tests: pricing, cart normalization, reservation arithmetic.
10. DB: the migration adds a trigger preventing UPDATE of `termsSnapshot`, `termsHash`, `unitPriceCents` and `grossCents` on `MarketOrderLine`.

**Routing:** Opus / Opus.

### SP-M3b: Payment finalization, webhook, buyer and admin order views

**Verdict: APPROVED.** About 20 files. No migration, unless an index is needed.

1. `src/lib/market/finalize.ts`: `finalizeMarketOrder(gateway, session)` is called from the webhook, the success page and the admin tools. It does not check the feature flag (a payment in flight must always finalize).
   - Verify `mode==="payment"`, `payment_status` paid, `metadata.userId` equals the order buyer, session id and currency match, and the total equals our expected total (items + shipping − discount + tax).
   - Read the per-line Stripe amounts (`listLineItems` with tax and discount expansion; `has_more` aborts). Verify the sum equals `amount_total`.
   - State flip with `updateMany({where:{id,status:"PENDING"}})`; a count of 0 means return, as `finalizeBookCart` does. Wrap the post-payment effects in `pg_advisory_xact_lock(hashtext(id))`.
2. Processing fee: take the actual fee from the charge's balance transaction (`retrievePaymentIntentFees`) and allocate it across lines by paid share (items + shipping − discount, excluding tax) using largest remainder.
   - If the fee is not available yet, mark it pending. The payout step (M3d) completes it before transferring.
   - Apply per `termsSnapshot.processingPaidBy` (SELLER: deducted from seller net; PLATFORM: expense).
3. Ledger journal for the payment (`order:<id>:paid`, balanced): buyer cash in; tax payable; seller payable per sub-order; platform revenue (fee); processing expense or seller deduction; discount expense; shipping to seller payable.
4. Commission accrual per line via `accrueLineCommission` (M1d), with the promo `usedCount` incremented once per order (inside the first-flip transaction). The cost of blocked commission is audited.
5. Webhook wiring: one `else if (cs.metadata?.marketOrderId)` branch in `checkout.session.completed`, an `expired` branch (cancel the order and release reservations), and `charge.refunded` / `charge.dispute.created` cases that delegate to `src/lib/market/webhook.ts`.
   - Everything goes through `claimEvent`. A replay returns 200 and changes nothing. A failure marks FAILED and returns 500 so Stripe retries.
6. Success page `/account/market-orders/[id]?checkout=success` retrieves the session server-side and calls `finalizeMarketOrder`, the idempotent fallback when the webhook secret is absent. It never trusts query parameters.
7. Buyer pages: `/account/market-orders` (list) and `/[id]` (detail, per-seller status, tracking). Scoped to `buyerId = session.user.id`.
8. Admin: `/admin/market/orders` and `/[id]` (read-only breakdown by line: fee, processing, commission, net, ledger entries link).
9. Admin Preview tools, visible only when `getGateway()` is simulated and `VERCEL_ENV==="preview"`: "Simulate payment" runs the same `finalizeMarketOrder` with a synthetic session. It audits `market.simulated.payment` and sets `simulated=true` on the order and its ledger rows.
10. Buyer notification and email (simulated in Preview) on payment.
11. Unit tests: fee and processing allocation conservation across multi-seller carts, and replay idempotency using a fake db layer.

**Routing:** Opus / Opus.

### SP-M3c: Seller fulfillment and status machine

**Verdict: APPROVED.** About 16 files. No migration.

1. Seller portal `/account/seller/orders` and `/[id]`. Roles: OWNER, MANAGER and STAFF can accept and ship.
2. Pure state machine (unit-tested): PAID → ACCEPTED → SHIPPED → DELIVERED → COMPLETED; PAID/ACCEPTED → CANCELED (seller cancel triggers a full refund, wired in M3d). No backwards moves. Transitions use `updateMany` with a `where status` guard.
3. Ship requires carrier and tracking number (validated length and charset). Stock `reservedQty` converts to a real decrement (`stockQty -= n; reservedQty -= n`) at payment, not at ship.
4. Delivery: the buyer can mark "received", or it auto-completes N days after shipping (default 14, from terms `returnWindowDays` or a `market.autoDeliverDays` Setting). Auto-delivery runs inside the payout sweep (M3d) and the "Run now" button, since cron is disabled in Preview.
5. `payoutEligibleAt = deliveredAt + payoutDelayDays` (default 7, from terms).
6. SLA: a handling-time warning chip only. No auto-cancel (that is M5).
7. Audit events and buyer notifications on accept, ship and deliver.
8. e2e (scoped): seller ships a seeded paid sub-order. Use the simulate-payment tool to create the paid fixture.

**Routing:** Sonnet / Sonnet.

### SP-M3d: Payouts, refunds, reversals, reconciliation

**Verdict: APPROVED.** About 22 files. Migration `20261227_market_m3d_payouts` for `MarketRefund` and `MarketTransfer` (small).

**Models**
- `MarketTransfer`: `id`, `subOrderId`, `sellerId`, `amountCents`, `stripeTransferId?`, `status`, `simulated`, `reversedCents Int @default(0)`, `idempotencyKey @unique`.
- `MarketRefund`: `id`, `orderId`, `lineId?`, `amountCents`, `stripeRefundId?`, `reason`, `initiatedBy`.

**Acceptance criteria**
1. `runPayoutSweep({now, limit})`:
   - Selects sub-orders in DELIVERED or COMPLETED where `payoutEligibleAt <= now`, `payoutHold = false`, seller ACTIVE with transfers active, and `transferredCents < sellerNetCents`.
   - Completes any pending processing fee first.
   - Creates `MarketTransfer` as an intent row first, then `gateway.createTransfer({amount, destination, source_transaction: chargeId, transfer_group})` with idempotency key `mkt-transfer-<subOrderId>-<n>`. On success it posts the journal SELLER_PAYABLE → PAYOUT_CLEARING.
   - A crash between the Stripe call and the ledger write is recovered by the idempotency key plus a `transfers.list({transfer_group})` lookup.
2. Negative-payable netting: where the seller owes money (refund after payout, reversal failure), the sweep nets it against the next transfer. The seller payable account may go negative and is visible in admin.
3. `POST /api/admin/market/orders/[id]/refund` (SUPER_ADMIN): full or per-line partial.
   - `createRefund` first (amount in cents, idempotency key from a client-supplied nonce), then per-seller transfer reversals sized with the cumulative-proportion rule (section 4), then commission reversal. Mark the mirror `CommissionLedger` row REVERSED and set `reversedAt`, `reversalReason`.
   - Journals post for each step. If a reversal fails for insufficient seller balance, record the negative payable and flag the transfer for admin review.
   - Statuses update on `MarketOrder`, `SubOrder` and `MarketOrderLine.refundedCents`.
4. Seller-initiated cancel before shipping calls the same refund path (full refund).
5. `charge.dispute.created`: set `payoutHold = true` on the affected sub-orders and audit it. Full dispute handling is M5 (not built here).
6. Admin payout console `/admin/market/payouts`: eligible and held lists, hold and release (SUPER_ADMIN), "Run payout sweep now" and "Run auto-delivery now" buttons, with simulated rows badged.
7. Cron: register `market-payouts` in `cron.ts` and `vercel.json` (daily). It no-ops if `isMarketEnabled()` is false.
8. Reconciliation: extend M1d's `reconcileLedger` to compare real charges, transfers and refunds by `transfer_group`. The M3 exit test is "test purchase from two sellers pays each seller, FNO and the referrer correctly; refund claws everything back; replayed webhooks change nothing" (needs real test mode, see section 3).
9. Unit tests: refund proportion exactness (full refund returns every cent, including fee and commission), multi-seller allocation, reversal failure path, idempotent sweep.

**Known gaps for SP-M3d** (left open by the SP-M1d review, in `src/lib/market/reconcile.ts` and `reconcile-core.ts`)
- Transfer reversals are not flagged. A reversal in Stripe with no ledger entry is counted under `otherStripe` instead of being reported as `missing_in_ledger`, although only the marketplace makes transfers.
- False variances at the edges of the date range. When a Stripe object has activity both inside and outside the range, ledger entries from outside are added but the matching Stripe transactions are not fetched, so a correct payment can show as `amount_differs`.
- Reconcile matches on `stripeRef`. Every PLATFORM_CASH, PAYOUT_CLEARING and REFUND_CLEARING entry must carry the id of its Stripe object (charge, transfer, refund or reversal), or it is reported as `no_stripe_ref`.

**Routing:** Opus / Opus.

### SP-M4a: Service schema, availability and slot generation

**Verdict: APPROVED.** About 14 files. Migration `20261228_market_m4a_booking`.

**Enum:** `BookingStatus` {PENDING_PAYMENT, CONFIRMED, COMPLETED, CANCELED_BY_BUYER, CANCELED_BY_SELLER, NO_SHOW, EXPIRED}.

**Models**
- `AvailabilityRule`: `sellerId`, `weekday 0-6`, `startMinute`, `endMinute`, `active`.
- `AvailabilityException`: `sellerId`, `date`, `closed Bool`, `startMinute?`, `endMinute?`.
- `Booking`: `id`, `orderLineId @unique`, `listingId`, `sellerId`, `buyerId`, `status`, `startAt`, `endAt`, `serviceAddress Json`, `depositCents`, `balanceCents`, `balanceSessionId?`, `balancePaidAt?`, `completedAt?`, `confirmedByBuyerAt?`, `autoReleaseAt?`, `cancelReason?`.
  - `@@index([sellerId,startAt])`, `@@index([buyerId])`.

**Acceptance criteria**
1. A pure `generateSlots({rules, exceptions, existingBookings, durationMinutes, leadTimeHours, tz, from, to})`, DST-safe via the seller's IANA tz, with unit tests including a DST transition week and double-booking prevention.
2. Capacity rule (proposed default): one booking at a time per seller. An overlap check runs inside a transaction with an advisory lock on `sellerId`, plus a DB exclusion constraint on `(sellerId, tstzrange(startAt,endAt))` for active statuses if `btree_gist` is available. If the extension isn't permitted on Neon, rely on the advisory lock and document it.
3. Seller portal `/account/seller/availability` (weekly rules and exceptions).
4. `GET /api/market/listings/[id]/slots?from&to` (rate limited). Slot generation returns only start times, never other buyers' data.
5. Service-area enforcement: a booking request's address must pass `serviceAreaMatches` (M2a), and the server rechecks it at checkout.
6. Unit tests for slots and the service-area function.

**Routing:** Opus / Sonnet.

### SP-M4b: Booking checkout and deposit

**Verdict: NEEDS CLARIFICATION (O3).** About 18 files. No migration.

1. `POST /api/market/checkout/booking`: reuses the M3a order engine. The line is type SERVICE; the terms snapshot includes the deposit and cancel policy. It creates a `Booking` in PENDING_PAYMENT, and a slot hold lasting 30 minutes (matching the checkout expiry).
2. Charge only the deposit (`depositBps` of the price, rounded half-up) at booking. Platform fee is computed on the full service price at booking and recognized proportionally to cash collected, via the cumulative-proportion rule.
3. On payment (finalize extended for SERVICE lines): Booking → CONFIRMED, `autoReleaseAt` unset until completion.
4. Hold expiry releases the slot (lazy, like stock reservations, plus the admin "Run now").
5. Buyer `/account/bookings` and `/[id]`, and seller `/account/seller/bookings`.
6. `bookingEnabled` flag gates the Book button and the API.
7. Preview: Stripe test card; slot arithmetic tested.

**Routing:** Opus / Opus.

### SP-M4c: Booking lifecycle (complete, balance, cancel, no-show, release, messaging)

**Verdict: NEEDS CLARIFICATION (O3).** About 22 files. No migration.

1. Seller marks COMPLETED. This creates a **balance Checkout Session** (`balanceCents`, idempotency key `mkt-balance-<bookingId>`, 7-day expiry) and notifies the buyer. This is the proposed default in preference to saving the card for an off-session charge, to avoid SCA failures (O3).
2. Balance paid (webhook or success page, same finalize path): ledger journal and `autoReleaseAt = now + N days` (default 7). Buyer can confirm early. Payout eligibility follows release.
3. Unpaid balance at expiry: an admin queue entry, and the seller is paid out on the deposit only (proportional fee). Flagged default (O3).
4. Cancellation rules (`cancelFreeHours`, default 48):
   - Buyer cancels ≥ cutoff before start: full deposit refund via M3d refund path (platform fee returned).
   - Buyer cancels later, or no-show: deposit forfeited to the seller, the platform keeps its proportional fee.
   - Seller cancels: always a full refund.
5. Reschedule: buyer or seller may reschedule once, ≥ the same cutoff, through the slot function. It keeps the same order line. Audited.
6. Messaging: on booking confirmation create a `Conversation` between the buyer and the seller owner plus managers (existing models `Conversation`, `ConversationParticipant`, `DirectMessage`). The booking page embeds the thread. Check the existing messaging API for reuse before writing a new one.
7. Settlement sweep: `runBookingSweep` for auto-release and unpaid-balance expiry, wired into `cron.ts` (disabled in Preview) with an admin "Run now". Use a feature flag check as in M3d.
8. Audit events `market.booking.*` for every transition. Notifications for each party.
9. e2e (scoped): the Booking exit criterion "a provider completes a booked job end to end in preview; cancellation and no-show paths settle the ledger correctly" is covered by unit tests of the lifecycle and one scoped e2e on the happy path plus one cancellation path.

**Routing:** Opus / Opus.

### Routing summary

| Sprint | fno-sprint | fno-test |
|---|---|---|
| M0a | Sonnet | Sonnet |
| M1a | Opus | Sonnet |
| M1b | Sonnet | Sonnet |
| M1c | Opus | Sonnet |
| M1d | Opus | Opus |
| M2a | Opus | Sonnet |
| M2b | Sonnet | Sonnet |
| M2c | Sonnet | Sonnet |
| M2d | Sonnet | Sonnet |
| M3a | Opus | Opus |
| M3b | Opus | Opus |
| M3c | Sonnet | Sonnet |
| M3d | Opus | Opus |
| M4a | Opus | Sonnet |
| M4b | Opus | Opus |
| M4c | Opus | Opus |

## 2. Conflicts and money-math rules

**Money-math rules (referenced by M0a/M3/M4)**
- **Representation.** Cents as `Int`, basis points as `Int`, no floats. Cap any single amount at 100,000,000 cents.
- **Take fee.** `fee = floor((gross × bps + 5000) / 10000)`, half-up, per line. Then apply min and max per line, cap the result at the line amount, then add the fixed fee per sub-order.
- **Commission.** `floor(listCents × rateBps / 10000)`, capped at the line's fee and at `commissionCapBps`. Floor means commission never exceeds what the take funds.
- **Seller net.** Always the remainder: `gross + shipping share − fee − processing share`. Never computed independently, so every cent is accounted for.
- **Allocation (processing, shipping tax, refund tax).** Largest remainder over weights, ties broken by line id. The sum always equals the total.
- **Refunds.** Cumulative proportion: `kept(refunded) = floor(amount × (gross − refundedCum) / gross)`, and the reversal delta is `previousKept − newKept`. Reversing the whole line returns every cent of fee, commission and tax.
- **Tax.** Collected by FNO as marketplace facilitator and never transferred to sellers. It sits in `TAX_PAYABLE`.
- **Terms snapshot.** Written at order creation, hashed, and protected by a DB trigger. Resolved terms plus the source rows `{id, version}` plus the agreement version.
- **Ledger.** Append-only (DB trigger), balanced journals, unique `idempotencyKey`, compensating entries only, and one audit row per journal.
- **Webhook idempotency.** `StripeEventLog` event claim plus state-flip guards (`updateMany where status`) plus Stripe idempotency keys. All three layers are required; the guards cover the case where our own retry (not Stripe's) re-enters the code.
- **Negative platform net** (discount plus commission exceeding the fee) is allowed and shown in admin, as §3.3 shows $0.00. The ledger must still balance.

**No-self-commission enforcement points**
1. **Quote and checkout create:** compute and store `commissionBlockedReason` on the line snapshot (informational; the buyer keeps the discount).
2. **Accrual (authoritative):** `accrueLineCommission` inside the finalize transaction.
3. **Approval:** when a PENDING commission is approved (the existing approve flow or the pending-window expiry), re-run `evaluateCommission`. If the affiliate has since become a SellerMember or shares an account, reverse it with `market.commission.blocked`. This closes the "added as a team member during the pending window" loophole.
- Every block writes an audit entry and never silently disappears.
- Household and related-party detection is out of scope: team members and shared payout accounts only (the spec's proposal).

**Conflicts with governing rules**
- Rule 7 (no Phase N+1): reserves (`reserveBps`), holds for new sellers and dispute workflows are M5. They are schema-allowed as nullable fields only, with no behaviour in this build. `charge.dispute.created` only sets a payout hold.
- Rule 3 (don't invent business rules): every default in section 4 is a flagged proposal, stored as configuration (terms rows or Settings), never hard-coded.
- Rule 5 (auditable): covered by the audit list per sprint.
- Rule 4 (server-side authz): the G-conventions above.

## 3. What cannot be tested in Preview, and how to degrade safely

| Gap | Effect | Build-around |
|---|---|---|
| No `STRIPE_WEBHOOK_SECRET` in Preview | The existing handler returns 500 for every event, so no event ever finalizes. | (a) Success-page server-side finalize via `retrieveCheckoutSession`. (b) Admin "Pull status from Stripe" action on any PENDING order. Both call the same idempotent `finalizeMarketOrder`. Real test-card payments then work with no webhook. (c) Owner adds a test-mode endpoint to confirm the webhook path itself. |
| Connect not enabled | `accounts.create` fails. | `ConnectNotEnabledError` plus the simulated gateway. |
| Stripe Tax not enabled | `automatic_tax` errors at session creation. | `market.automaticTax` off means tax 0 and `taxCalculated=false`, shown to buyer and admin. Production refuses to enable checkout until it is on. |
| Cron disabled | No payouts, auto-release or reservation sweeps. | Admin "Run now" buttons over the same lib functions, plus lazy triggers. The cron entry itself is only verifiable after release. |
| Cloudinary uploads disabled | No listing image upload. | Accept existing public Cloudinary URLs. |
| Email simulated | No real mail. | Assert on `Notification` rows. |
| Connect Express onboarding is hosted by Stripe | Playwright can't automate it. | Owner completes onboarding manually for 2 test sellers once, using Stripe's test values (SMS code 000-000, test DOB, `address_full_match`, test ID number). Store the resulting `acct_` ids in the Preview seed for live-test e2e. |

**Simulated gateway design (concrete)**
- `getGateway()` returns the simulated gateway only when `VERCEL_ENV==="preview"` AND `market.stripeMode==="simulated"`. A production env or a live key makes selection throw at call time.
- Simulated ids are prefixed `*_sim_*`. Ledger rows and orders are flagged `simulated=true`. Every UI shows a SIMULATED badge, and every simulated action writes `market.simulated.*`.
- The live gateway refuses sim ids, and the simulated gateway refuses real ids, so the two can't mix on one seller.
- The reconcile report skips simulated rows and reports their count.
- Switching a seller from simulated to live is by creating a new real account, never by editing an id.

**Stripe facts to rely on (verified against the Connect docs)**
- Test card `4000 0000 0000 0077` credits the platform's available balance directly (not pending). Useful for testing transfers without `source_transaction`.
- Checkout `payment_intent_data.transfer_group` is supported.
- `source_transaction` is always used for marketplace transfers (see finding 5).

**To verify during M1c and M3a (could not confirm from the pages I read)**
- That `stripe.tax.settings` exists in stripe-node ^17.3.1 (used for the readiness probe).
- Product tax codes (`txcd_99999999` general goods, `txcd_20030000` general services).
- Whether Vercel Deployment Protection blocks Stripe webhooks to Preview. If it does, use the protection-bypass query parameter on the webhook URL.
- That `debit_negative_balances` applies to Express accounts.

## 4. Owner decisions (minimal)

**Requires the owner (cannot be defaulted)**
- **O1: Stripe dashboard steps (test mode).**
  - Enable Connect (platform profile).
  - Set up Stripe Tax: head-office address, default tax code and behaviour.
  - Create a test-mode webhook endpoint on the development branch alias, subscribed to `checkout.session.completed` and `.expired`, `charge.refunded` and `charge.dispute.created`. The branch alias host matches the `preview-safety.cjs` allowlist.
  - Put the signing secret into Vercel Preview env, scoped to `development`.
  - Complete Express onboarding manually for two test sellers.
  - Needed before SP-M1c can be verified live. The build proceeds in simulated mode without it.
- **O2: Approve the money defaults below** (needed before M3a starts; each is one line).
- **O3: Approve the service-booking defaults** (needed before M4b starts).
- **O4: Acknowledge the M1 reconcile exit-criterion trim** (reconcile is proven at M3d, not M1d).
- **O5: Pilot sellers (5–10)** and the **tax-exempt question** (D12, still unanswered). Neither blocks M0–M4; both gate the pilot.

**O2 and O3 are APPROVED (owner, 2026-12-24). The authoritative values are in `docs/market/APPROVED_RULES.md`; where it differs from the table below, it wins.** Changes from the table: tracking number required to mark shipped (R3); payout is weekly, 7 days after delivery, 14 days for NEW-tier sellers (R5-R7); on a refund the processing fee is NOT returned and the seller carries it, with a Super Admin waiver per order (R8, replaces "FNO absorbs"). The tax-exempt question is moved to the backlog (FNO is not tax exempt).

**Original proposed defaults for O2 and O3 (flagged; all are config, not code)**

| Topic | Default | Why it needs a look |
|---|---|---|
| Take-rate base | List price × qty, excluding shipping | Matches the §3.3 worked example |
| Shipping | Flat rate per seller per order, optional free-over amount | Per-seller shipping profiles |
| Delivery confirmation | Buyer "received" or auto after 14 days from shipping | No carrier-tracking integration yet |
| Payout timing | 7 days after delivery | §3.2 says "N days after delivery" |
| Commission source | `CommissionRule` appliesTo "MARKET", percentage only, capped at FNO's fee | Resolves finding 6 |
| Self-referral | Buyer = code owner also blocks commission | Spec §6H lists it; not in the owner rule text |
| Blocked commission | Buyer keeps the discount | Spec's own proposal |
| Processing fee on refunded amounts | FNO absorbs it (the seller is made whole) | Stripe doesn't return fees on refunds |
| Seller owes money after payout | Net against the next payout; admin visible | Needs a clear policy in the seller agreement |
| Stock reservation | 30 minutes (Stripe's minimum session expiry) | |
| Service capacity | One booking at a time per seller | |
| Service cancellation | Free cancellation ≥ 48h before start; later or no-show forfeits the deposit; seller cancel is a full refund | Business rule, per listing configurable |
| Balance collection | Second Checkout link at completion, 7-day expiry; unpaid means deposit-only payout and an admin queue | Alternative: save the card and charge off-session |
| Auto-release | 7 days after balance paid | |
| Admin permissions | SUPER_ADMIN for flags, terms and document publish, refunds, and payout release/hold; ADMIN for sellers and moderation | |
| Seller e-sign | Typed name plus checkbox, with IP and user agent captured | |
| Buyer account requirement | Any signed-in user (D11); no membership needed | |

## 5. Items for the orchestrator before dispatching

1. Pass fno-sprint these overrides to its own file: use typed Prisma access (run `npx prisma generate`, no casts), migrations named `20261226_market_*`, and the route-audit and unit-test build gates.
2. Never push to `main`. The Preview URL pattern in `preview-safety.cjs` is the only allowed host.
3. Run `fno-verify` scoped to `market-*` specs only (the existing rule about full-suite runs and mailbox suspensions applies).
4. Keep `FNO_MARKET_PROD_UNLOCK` unset anywhere but a deliberate pilot release.
5. Sprint order: M0a → M1a → M1b → M1c → M1d → M2a → M2b → M2c → M2d → M3a → M3b → M3c → M3d → M4a → M4b → M4c. Hold the check-in after M4c; M5 is not authorized.

**Key files reviewed:** `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/docs/FNO_MARKETPLACE_SCOPE.md`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/scripts/build.sh`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/scripts/audit-v62-routes.mjs`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/scripts/preview-safety.cjs`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/pages/api/webhooks/stripe.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/lib/commission.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/lib/book-cart-fulfillment.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/pages/api/checkout/create-cart-session.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/pages/api/products.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/pages/api/admin/affiliates/[id].ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/lib/admin-workspaces.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/src/pages/api/cron.ts`, `/Users/john.shaw/Documents/Claude/Projects/FixerNationOrg/prisma/schema.prisma`.