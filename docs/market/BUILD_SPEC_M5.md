# Fixer Market M5 build spec: Pilot readiness (from fno-requirements, 2026-12-24)

Companion to `docs/market/BUILD_SPEC.md` (M0-M4). Conventions G1-G12, the money-math rules and the gateway design there apply here unless this file says otherwise. Source of truth for scope: `docs/FNO_MARKETPLACE_SCOPE.md` §8 (M5 row and pilot launch gate), §6A, §6E-§6I, §9, §12.

**Overall verdict: NEEDS CLARIFICATION.** Nothing makes M5 impossible, but three things must happen first:

1. The owner authorizes M5. `BUILD_SPEC.md` section 5 says to stop after M4c.
2. M2, M3 and M4 are built. On 2026-12-24 only M0a-M1d exist, so every M2-M4 table or lib named here is **spec only** and must be re-checked against real code before dispatch.
3. The owner answers the open decisions below. Upstream items U1-U7 (section 1) should be folded into the M2-M4 sprints *before* those are built; they are cheap now and expensive later.

## 0. Open decisions

The scope doc doesn't settle any of these. Each has a recommended default. **The default is a proposal, not a rule.** Values live in configuration (section 2), start unset, and the feature that needs one stays off until it is set.

| ID | Decision | Recommended default | Stored in | Blocks |
|---|---|---|---|---|
| OD1 | New-seller reserve percentage | 10% of seller net, sellers in tier NEW only | `CommercialTerms.reserveBps` (exists), TIER row for NEW | M5a turn-on |
| OD2 | How long a reserve is held | 90 days after payout eligibility. Card disputes usually arrive within 120 days of payment, so 90 leaves a gap; 120 closes most of it but ties up cash longer | `CommercialTerms.reserveReleaseDays` (new) | M5a turn-on |
| OD3 | What "new-seller hold" means, and its length | Extra days added to `payoutEligibleAt` for orders placed while the seller is tier NEW; 7 days | `CommercialTerms.holdDaysNewSeller` (exists) | **M5a build** (the meaning) |
| OD4 | When a seller stops being NEW | Admin decision only, no automatic promotion | `Seller.tier` (exists) | none |
| OD5 | Return window, reasons accepted, who pays return shipping, restocking fee | 30 days from delivery; seller pays when the item is wrong or faulty, buyer pays for change of mind; no restocking fee in the pilot | `returnWindowDays` in terms; rest `market.policy.returns.*` | M5b turn-on |
| OD6 | Buyer protection: what is covered, claim window, cap per order | Not received, not as described, service not performed or materially different. 30 days from delivery or service date. Cap = amount paid for that line | `market.policy.protection.*` plus the versioned document | M5b turn-on |
| OD7 | Who pays for a protection refund when the seller's money can't cover it | Seller first (reserve, then next payouts), FNO absorbs the rest | `market.policy.protection.shortfallPayer` | **M5c build** |
| OD8 | Seller response time on a case, and what happens at expiry | 3 business days, then escalate to an admin. No automatic refund | `market.policy.cases.sellerResponseHours` | M5b turn-on |
| OD9 | Who may decide a case | ADMIN recommends; SUPER_ADMIN approves anything that moves money (matches G3) | code, per G3 | M5c build |
| OD10 | Who bears a lost chargeback and Stripe's dispute fees | Seller bears the disputed goods or service amount; FNO bears fraud-reason losses and all Stripe dispute fees | `market.policy.disputes.*` | **M5d build** |
| OD11 | When to take back money already sent to a seller on a chargeback | Hold unsent money at once; reverse sent money only after a loss or when FNO accepts the dispute (Stripe's own guidance) | `market.policy.disputes.reversalTiming` | M5d build |
| OD12 | Internal deadline for evidence | Seller supplies it within 3 days; FNO submits at least 48 hours before Stripe's `due_by` | `market.policy.disputes.sellerEvidenceHours`, `.submitBufferHours` | M5d turn-on |
| OD13 | Who can review, and until when | Buyer of that line, once DELIVERED/COMPLETED (goods) or COMPLETED (service), for 90 days. A refund does not remove the right to review | `market.policy.reviews.*` | M5e turn-on |
| OD14 | Are reviews checked before or after they appear | Before, for the pilot. Same criteria for every star rating | `market.policy.reviews.premoderate` | M5e turn-on |
| OD15 | Can a buyer edit a review; can a seller reply | One edit within 14 days, re-moderated; one seller reply, also moderated | `market.policy.reviews.*` | M5e turn-on |
| OD16 | Report threshold that hides a listing automatically | None. Three open reports raises priority; only an admin hides | `market.policy.reports.*` | M5f turn-on |
| OD17 | Who can report a listing | Any signed-in user, rate limited | code (G5) | M5f build |
| OD18 | Which badges exist and how each is verified | License and Insurance only. An admin checks the issuer's public register or certificate, records what was checked and when, and sets an expiry | `market.policy.badges.*` | **M5f build** |
| OD19 | Can an unlicensed or uninsured provider list a service | Allowed with no badge, except in categories the owner marks "license required" | `MarketCategory.requiresCredential` (new) | M5f build |
| OD20 | Scorecard metrics, targets, and any automatic consequence | §6G's three (defect rate, late shipment, response time) plus cancellation rate and rating. Admin-only, no automatic penalty, nothing shown under 10 orders | `market.policy.scorecard.*` | M5g turn-on |
| OD21 | Auto-cancel orders the seller never accepts or ships | Off in the pilot; an overdue order goes to an admin queue. `BUILD_SPEC.md` M3c defers this to M5 | `market.policy.sla.*` | M5g turn-on |
| OD22 | Public link to `/market` in the site header | On only when the owner flips it, after gate sign-off | `market.headerLink` | M5h |
| OD23 | How long the "test period" is for the zero-variance check | 14 consecutive daily runs, with at least one refund, one lost dispute and one booking inside it | `market.policy.gate.reconcileDays` | M5h |
| OD24 | Policy wording: buyer protection, returns, reviews, seller responsibility for chargebacks | Owner writes or approves. Shipped as "DRAFT, not counsel reviewed" (D12) | `MarketDocument` | Launch gate, item 4 |

**Raise with the owner separately (not in the scope doc):**

- **INFORM Consumers Act (US).** The FTC page says it covers marketplaces with sellers of new or unused consumer goods who reach 200 sales *and* $5,000 in 12 months. It requires collecting and verifying seller identity, a phone and electronic reporting route on those listings, and disclosure above $20,000. A 5-10 seller pilot may stay under it. M5g adds a counter that warns early. It is not legal advice and compliance is not built here.
- **Tax on lost chargebacks.** See S9 below. Needs a tax professional.
- **Tax-exempt status** is still unanswered (D12). It gates the pilot.

## 1. Findings that change the plan

### Upstream changes: fold into M2-M4 before they are built

- **U1. A booking has two charges, but the schema tracks one (M4a).** The balance is a second Checkout Session. `Booking` stores only `balanceSessionId`, and `MarketOrder.stripeChargeId` holds the deposit. A refund, transfer or chargeback on the balance can't be matched to an order. Add `balancePaymentIntentId?` and `balanceChargeId? @unique` to `Booking` in the M4a migration, and transfer balance money with the *balance* charge as `source_transaction`.
- **U2. `returnWindowDays` is used for two things (M3c).** M3c item 4 also offers it as the auto-delivery delay. Use `market.autoDeliverDays` there and keep `returnWindowDays` for returns only.
- **U3. One boolean can't hold several reasons (M3a/M3d).** `MarketSubOrder.payoutHold` is overwritten by any release, so clearing a manual hold would also clear a chargeback hold. M5a adds a hold table. In M3d, put every hold write behind one helper, `setPayoutHold()`, so M5a replaces one function.
- **U4. The sweep would treat a reserve as unpaid forever (M3d).** Its condition is `transferredCents < sellerNetCents`. Put "how much is payable now" in a pure `payableNow()` function so M5a can subtract reserves there. Likewise put refunds in `src/lib/market/refund.ts`, not inside the route handler; M5c and M5d both call it.
- **U5. Turning the market off strands existing buyers and sellers (G6, M3d item 7, M4c item 7).** With `market.enabled` off, order pages return 404 and the payout sweep stops. That is also gate item 5's rollback switch. Only browse, cart, new checkout and new bookings should follow the flag. Existing orders, bookings, cases, chargebacks and sweeps should keep working for people already on record. M5a adds `market.payoutsPaused` as the separate pause.
- **U6. A chargeback doesn't say which seller it concerns (M3d item 5).** It names a charge, and one charge covers several sellers. "Affected sub-orders" must mean *all* sub-orders on that charge until an admin narrows it.
- **U7. M2a's `licenseNote` and `insuranceNote` are unverified text from the seller.** Shown next to a verified badge they'd look verified. Label them "Provided by the seller, not checked" in M2d.

### Conflicts with what is already built (checked in the code)

- **C1. `StripeGateway` has no dispute methods** (`src/lib/market/gateway/types.ts`). M5d adds them to the live and simulated versions.
- **C2. The webhook handles no refund or dispute event today** (`src/pages/api/webhooks/stripe.ts`). M3b adds `charge.refunded` and `charge.dispute.created`; M5d adds the rest.
- **C3. Ledger enums need new values.** Existing: 9 `LedgerAccount`, 8 `LedgerEntryType`. M5 adds values with `ALTER TYPE ... ADD VALUE` in a migration of its own, because Postgres can't use a new enum value in the transaction that adds it. This is a deliberate exception to the "touch no existing enum" rule and affects market-only enums.
- **C4. `compareLedger()` only counts entries on PLATFORM_CASH, PAYOUT_CLEARING and REFUND_CLEARING that carry a `stripeRef`.** Chargeback cash must therefore post to PLATFORM_CASH with the dispute id as `stripeRef`. An unrecorded marketplace chargeback would today land in `otherStripe`, which isn't an error. M5d must make it one.
- **C5. Reconciliation is not nightly.** M1d runs on demand for up to 31 days and stores nothing, and M3d schedules only `market-payouts`. Gate item 2 needs a stored history, so M5h adds it.
- **C6. New `CommercialTerms` columns are safe.** The immutability trigger compares the whole row, so it covers them automatically. `TERMS_FIELDS` in `terms.ts`, `terms-form.ts` and the diff view must all gain `reserveReleaseDays`. Old order snapshots won't have it: treat missing as "no reserve".
- **C7. `DirectMessage` rows can be deleted** (`deletedAt`), so they are weak evidence. Cases get their own append-only message table.
- **C8. `ProviderApplicationDetail` already holds `licenseNumber`, `insuranceCarrier` and `insuranceExpiry`** as free text from the applicant. Use them to prefill a credential request, never as verification.
- **C9. Uploads are disabled in Preview**, and the existing helpers return public Cloudinary URLs. Photos of damage and insurance certificates are private. M5 takes text and tracking numbers only; files go through the Stripe Dashboard for chargebacks. Private uploads are a later item.
- **C10. stripe-node 17.7.0 is pinned to API version `2025-02-24.acacia`.** Its dispute status type lacks `prevented`, `appeal_needs_response` and `appeal_under_review`, which current docs list. Store the status as text and send unknown values to an admin.

- **C11. Reconcile gives false variances at the edges of a date range.** `BUILD_SPEC.md` SP-M3d now lists this as a known gap, along with unflagged transfer reversals. It matters more here: a chargeback's withdrawal and its return share one dispute id but can be months apart, and M5h runs one day at a time. Both gaps must be closed in M3d before M5d, or gate item 2 can never stay at zero. M5d and M5h each need a test for it.

### Stripe facts

**Verified in Stripe's current docs, 2026-12-24**

- **S1.** With separate charges and transfers, Stripe debits the disputed amount *and* fees from the platform, not the seller. The platform's account responds. ([Connect disputes](https://docs.stripe.com/connect/disputes))
- **S2.** Recover from the seller with a transfer reversal. If you accept, reverse at once. If you challenge, wait: win means don't reverse, lose means reverse.
- **S3.** A reversal needs enough available balance on the connected account (or connected reserves). ([Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers))
- **S4.** While a dispute is open you can't issue a separate refund for that payment. An inquiry (`warning_*`) is different: a full refund may resolve it, a partial one won't. Use `is_charge_refundable`. ([How disputes work](https://docs.stripe.com/disputes/how-disputes-work))
- **S5.** Customers usually have 120 days from payment. For a future service the window generally starts on the service date. Responses are usually due in 7-21 days, so always use `evidence_details.due_by`. Missing it loses automatically. Review usually takes 60-75 days.
- **S6.** Evidence goes in once. `submit` **defaults to true**, so saving a draft must send `submit:false` explicitly. Text is capped at 150,000 characters in total. ([Update a dispute](https://docs.stripe.com/api/disputes/update)) Closing a dispute accepts the loss and is irreversible.
- **S7.** Events: `charge.dispute.created`, `.updated`, `.closed` (`lost`, `warning_closed`, `won`), `.funds_withdrawn`, `.funds_reinstated`; also `radar.early_fraud_warning.created` and `refund.failed`. ([Event types](https://docs.stripe.com/api/events/types)) A `lost` dispute can later become `won`, and one payment can have several disputes. The disputed amount can differ from the charge.
- **S8.** Dispute withdrawals and returns are balance transactions of type `adjustment` whose source is the dispute, so C4's matching works.
- **S9.** Stripe Tax does **not** reduce reported tax when a dispute is lost, unlike a refund. A lost chargeback must leave TAX_PAYABLE alone by default. ([Tax reports](https://docs.stripe.com/tax/reports))
- **S10.** A platform may hold funds for a clear purpose and with a commitment to pay. The US limit is 2 years. Stripe says this is not escrow, so **never use the word "escrow" in product copy**. ([Manual payouts](https://docs.stripe.com/connect/manual-payouts))
- **S11.** Test cards: `4000000000002685` (not received), `4061219946393810` (fraud, asynchronous), `4000000000001976` (inquiry), `4000000000005423` (early fraud warning). Sending `winning_evidence`, `losing_evidence` or `escalate_inquiry_evidence` as `uncategorized_text` sets the outcome. ([Testing](https://docs.stripe.com/testing))

**Not verified: confirm during the sprint**

- The dispute fee amounts on FNO's account. Always read them from the balance transactions; never hard-code.
- Who covers negative balances on FNO's Express accounts (`controller.losses.payments`).
- That the simulated outcomes work through hosted Checkout with the pinned API version.
- Whether test-mode disputes always carry a realistic `due_by`.

## 2. Conventions added for M5

- **G13. Policy store.** `src/lib/market/policy-core.ts` (pure: keys, zod-style validators, recommended defaults) and `policy.ts` (reads `Setting` rows named `market.policy.*`). An unset key returns "not configured", never the default. The admin screen shows the recommendation next to an empty field. Changes are SUPER_ADMIN only and audited as `market.policy.changed` with old and new values.
- **G14. Snapshot the policy.** Cases, disputes and review windows copy the values in force when they open. Later changes never move an existing deadline.
- **G15. Participant access.** Existing-order features use `requireOrderParticipant()` (buyer of record, or SellerMember of that sub-order) and ignore `market.enabled` (see U5). Anything that starts a *new* sale still uses `marketGate`.
- **G16. No refund path of our own.** Every refund goes through M3d's `refund.ts`. Every transfer and reversal goes through the gateway.
- **G17. Draft wording.** Policy text lives in `MarketDocument` with the existing draft label. Screens link to it and don't restate terms.
- **G18. Buyer privacy.** Sellers see a case and the buyer's display name, never card, email or IP data. Reporter identity is admin-only.
- Migrations are `20261229_market_m5<x>_<desc>`. Enum additions go in a separate folder that sorts first, such as `20261229_market_m5a_0_enums`.

## 3. Sprint breakdown

| Sprint | Name | Hard dependencies |
|---|---|---|
| M5a | Payout holds, reserves, pause, policy store | M3d, M4c |
| M5b | Cases: buyer returns and problems, seller response | M5a, M3c, M4c |
| M5c | Admin case console and resolution | M5b, M3d |
| M5d | Chargebacks | M5a, M3b, M3d, U1 |
| M5e | Verified-purchase reviews | M3c, M4c, M2d, M5a (policy store) |
| M5f | Listing reports and credential badges | M2c, M2d, M5a (policy store) |
| M5g | Seller scorecards and overdue orders | M5c, M5d, M5e |
| M5h | Runbook, drills, reconciliation history, launch gate | all of the above |

M5e and M5f touch no money and can run alongside M5b-M5d.

### SP-M5a: Payout holds, reserves, pause and policy store

**Verdict: NEEDS CLARIFICATION (OD3 before build; OD1, OD2 before turn-on).** About 20 files. Migrations `20261229_market_m5a_0_enums`, `20261229_market_m5a_reserves`.

**Reads or extends:** `CommercialTerms`, `Seller.tier`, `MarketLedgerEntry` (M1); `MarketSubOrder.payoutHold`, `.payoutEligibleAt`, `.transferredCents`, `.sellerNetCents`, `MarketOrderLine.termsSnapshot` (M3a); `runPayoutSweep`, `MarketTransfer`, `refund.ts`, `/admin/market/payouts` (M3d); `runBookingSweep`, `Booking.autoReleaseAt` (M4c); `flags-core.ts`, `terms.ts`.

**Enums**
- `PayoutHoldReason` {MANUAL, CASE, CHARGEBACK, FRAUD_WARNING, SELLER_REVIEW}
- `ReserveStatus` {HELD, RELEASED, CONSUMED}
- `LedgerAccount` + {SELLER_RESERVE, DISPUTE_CLEARING, DISPUTE_EXPENSE, PROTECTION_EXPENSE}
- `LedgerEntryType` + {RESERVE_HOLD, RESERVE_RELEASE, DISPUTE_WITHDRAWAL, DISPUTE_REINSTATEMENT, DISPUTE_FEE, PROTECTION}

**Models**
- `MarketPayoutHold`: `id`, `subOrderId`, `sellerId`, `reason`, `refId?`, `note?`, `placedBy`, `placedAt`, `releasedAt?`, `releasedBy?`. Partial unique index on `(subOrderId, reason, refId)` where `releasedAt IS NULL`.
- `MarketSellerReserve`: `id`, `subOrderId @unique`, `sellerId`, `heldCents`, `consumedCents @default(0)`, `releasedCents @default(0)`, `releaseAt`, `status`, `simulated`. Check: `consumedCents + releasedCents <= heldCents`.
- `CommercialTerms.reserveReleaseDays Int?`.

**Acceptance criteria**
1. The policy store (G13) and `/admin/market/policy`. Each unset value shows the recommended default and which feature is waiting for it.
2. `payoutHold` becomes derived: true while any hold is unreleased. The migration backfills a MANUAL hold for rows already true. Releasing one reason never releases another.
3. Pure `reserve-core.ts`: `reserveFor(lines)` = Σ `floor(lineNet × reserveBps / 10000)` using each line's own `termsSnapshot`. A missing or null rate or duration means no reserve.
4. `payableNow()` = seller net after refunds − reserve still held − already transferred, never below zero. A sub-order is swept when that is above zero, it is eligible and it has no active hold.
5. The new-seller hold adds the snapshot's `holdDaysNewSeller` to `payoutEligibleAt`, following OD3.
6. Journals: hold = SELLER_PAYABLE → SELLER_RESERVE when the first payout runs; release = the reverse when `releaseAt` passes, then a normal transfer with the same `source_transaction`. Σ transfers never exceeds the charge.
7. A refund or lost chargeback uses the reserve first, then a transfer reversal, then the negative balance netted by M3d.
8. New flag `market.payoutsPaused` (SUPER_ADMIN, needs a reason). While on, no transfers or reserve releases go out. Refunds and reversals still work. It is independent of `market.enabled`.
9. The sweeps stop checking `market.enabled` (U5) and check `market.payoutsPaused`.
10. The payout console shows holds by reason, reserves and release dates. The seller portal shows held money, why, and when it's due. Never "escrow" (S10).
11. Audit: `market.payout.hold_placed|hold_released|paused|resumed`, `market.reserve.held|released|consumed`.

**Files:** `policy-core.ts`, `policy.ts`, `holds.ts`, `reserve-core.ts`, `reserve.ts`; edits to `terms.ts`, `terms-form.ts`, `flags-core.ts`, `payouts.ts`, `refund.ts` (last two from M3d); schema, migrations, pages, tests.

**Routes for `marketRoutes`:** `/admin/market/policy`, `/api/admin/market/policy`, `/api/admin/market/payouts/holds`, `/api/admin/market/payouts/pause`.

**Tests:** `market-reserve.test.mjs` (rounding, partial refund, full refund returns every cent, release after a partial consume, null snapshot), `market-holds.test.mjs` (two reasons, one released), `market-policy.test.mjs` (unset is never defaulted). Scoped e2e: `market-payout-holds.spec.ts`.

**Owner-only:** set OD1-OD3; publish the NEW-tier terms row.

**Routing:** Opus / Opus.

### SP-M5b: Cases (buyer returns and problems, seller response)

**Verdict: NEEDS CLARIFICATION (OD5, OD6, OD8 before turn-on).** About 22 files. Migration `20261229_market_m5b_cases`. Buildable against the policy store.

One `MarketCase` covers §7's `ReturnRequest` and buyer-protection disputes, because both have the same parties, deadlines and outcome. Card chargebacks are a separate table (M5d).

**Reads or extends:** `MarketOrder`, `MarketSubOrder`, `MarketOrderLine` (M3a); `Booking` (M4a); delivery timestamps (M3c); `MarketDocument`; `holds.ts` (M5a).

**Enums**
- `MarketDocKind` + {BUYER_PROTECTION}, in a separate enum migration
- `MarketCaseKind` {RETURN, NOT_RECEIVED, NOT_AS_DESCRIBED, SERVICE_PROBLEM}
- `MarketCaseStatus` {OPEN, SELLER_RESPONDED, AWAITING_RETURN, RETURN_IN_TRANSIT, RETURN_RECEIVED, ESCALATED, RESOLVED, WITHDRAWN}
- `MarketCaseOutcome` {REFUND_FULL, REFUND_PARTIAL, REPLACEMENT, NO_REFUND}

**Models**
- `MarketCase`: `id`, `orderId`, `subOrderId`, `lineId`, `bookingId?`, `buyerId`, `sellerId`, `kind`, `status`, `quantity`, `buyerStatement @db.Text`, `requestedCents`, `policySnapshot Json`, `protectionDocumentId?`, `sellerDueAt?`, `escalatedAt?`, `returnCarrier?`, `returnTracking?`, `returnReceivedAt?`, `outcome?`, `resolvedCents?`, `resolvedBy?`, `resolvedAt?`, `marketRefundId?`, `simulated`. Partial unique index: one unresolved case per line. Indexes `[status, sellerDueAt]`, `[sellerId, status]`, `[buyerId]`.
- `MarketCaseMessage`: `id`, `caseId`, `authorUserId?`, `authorRole` {BUYER, SELLER, ADMIN, SYSTEM}, `body @db.Text`, `adminOnly Bool`, `createdAt`. A trigger blocks UPDATE and DELETE (C7).

**Acceptance criteria**
1. Pure `case-core.ts` holds eligibility and the state machine. Goods use `deliveredAt`; services use `Booking.completedAt` or `endAt`. "Not received" opens once handling time plus the auto-delivery period has passed, or when marked delivered.
2. A case can't open if the window has closed, the line is fully refunded, or the charge has an open chargeback. In the last case the buyer is told the bank is handling it.
3. Opening a case places a CASE hold on that sub-order in the same transaction. Other sellers in the order are untouched.
4. The seller can accept a refund, propose a partial refund or replacement, approve a return, or decline with a reason. A seller acceptance creates a proposal; money moves only through M5c.
5. The buyer can withdraw or escalate once the seller has answered or run out of time. `sweepCases()` escalates overdue cases. It runs from cron job `market-cases` and from an admin "Run now" button.
6. Seller roles: STAFF can message; OWNER and MANAGER can accept or decline.
7. `/market/protection` shows the published BUYER_PROTECTION document. If none is published, protection wording is hidden everywhere. Drafts show the "not counsel reviewed" label and are refused on production.
8. Notifications go to the other party at each step (G9). Emails contain a link, not the statement text.
9. Rate limit: 5 new cases per user per day, 30 messages per hour.
10. A SellerMember can't open a case on their own shop's order.

**Files:** `case-core.ts`, `cases.ts`, `participant.ts` (G15); page and API files below; `docs/market/BUYER_PROTECTION_DRAFT.md` (skeleton with TODO markers, no invented terms); cron registration.

**Routes for `marketRoutes`:** `/market/protection`, `/account/market-cases`, `/account/market-cases/[id]`, `/account/market-cases/new`, `/account/seller/cases`, `/account/seller/cases/[id]`, `/api/market/cases`, `/api/market/cases/[id]`, `/api/market/cases/[id]/messages`, `/api/market/cases/[id]/actions`, `/api/market/seller/cases`, `/api/market/seller/cases/[id]/respond`, `/api/admin/market/cases/sweep`.

**Tests:** `market-cases.test.mjs` (each window boundary, each illegal transition, policy snapshot unaffected by later changes). Scoped e2e: `market-cases.spec.ts` (buyer opens, seller answers, a stranger and another seller get 404).

**Owner-only:** OD5, OD6, OD8; protection wording (OD24).

**Routing:** Opus / Opus.

### SP-M5c: Admin case console and resolution

**Verdict: NEEDS CLARIFICATION (OD7, OD9 before build).** About 14 files. Migration `20261229_market_m5c_case_decisions`.

**Reads or extends:** `MarketCase`, `MarketCaseMessage` (M5b); `refund.ts`, `MarketRefund` (M3d); reserves and holds (M5a); commission reversal through M3d.

**Model:** `MarketCaseDecision`: `id`, `caseId`, `outcome`, `amountCents`, `reason @db.Text`, `recommendedBy`, `approvedBy?`, `approvedAt?`, `executedAt?`, `refundNonce @unique`, `failure?`.

**Acceptance criteria**
1. `/admin/market/cases`: queue by status and deadline, filters, and counts in the sidebar badge pattern. `/[id]` shows the order line, tracking, both sides' messages, admin-only notes, seller history, ledger entries and money available (reserve, unsent, already sent).
2. ADMIN records a recommendation. SUPER_ADMIN approves anything with an amount (OD9). Approval shows who pays and how much *before* confirming.
3. Execution calls `refund.ts` with the decision's `refundNonce`. A retry can't refund twice. A Stripe failure leaves the case unresolved with the error recorded.
4. A return refunds only after RETURN_RECEIVED, unless an admin overrides with a reason.
5. If the charge has an open chargeback, refund is refused with an explanation (S4). An inquiry allows a full refund only.
6. A shortfall follows OD7. Any FNO-funded part posts to PROTECTION_EXPENSE against SELLER_PAYABLE, so it is visible and the ledger balances.
7. Resolution releases only this case's hold.
8. Both parties see the outcome and reason. Audit: `market.case.recommended|approved|refunded|declined|refund_failed`.

**Routes for `marketRoutes`:** `/admin/market/cases`, `/admin/market/cases/[id]`, `/api/admin/market/cases`, `/api/admin/market/cases/[id]`, `/api/admin/market/cases/[id]/recommend`, `/api/admin/market/cases/[id]/approve`, `/api/admin/market/cases/[id]/notes`.

**Tests:** `market-case-decisions.test.mjs` (double approval, failed refund then retry, shortfall split conserves cents, open-chargeback refusal). Scoped e2e: `market-case-admin.spec.ts` (ADMIN can't approve money; SUPER_ADMIN can).

**Owner-only:** OD7, OD9.

**Routing:** Opus / Opus.

### SP-M5d: Chargebacks

**Verdict: NEEDS CLARIFICATION (OD10, OD11 before build).** About 22 files. Migration `20261229_market_m5d_chargebacks`. The highest-risk sprint in M5.

**Reads or extends:** `StripeEventLog` and `claimEvent` (M1d); `webhook.ts`, `MarketOrder.stripeChargeId` (M3b); `Booking.balanceChargeId` (U1); `MarketTransfer`, `refund.ts`, `reconcile.ts` (M3d); holds, reserves and new ledger values (M5a); `gateway/*`.

**Models**
- `MarketChargeback`: `id`, `stripeDisputeId @unique`, `stripeChargeId`, `orderId`, `bookingId?`, `amountCents`, `reason`, `stripeStatus` (text, C10), `isInquiry Bool`, `refundable Bool`, `evidenceDueAt?`, `sellerDueAt?`, `evidenceDraft Json?`, `evidenceSubmittedAt?`, `submittedBy?`, `decision?` {CHALLENGE, ACCEPT}, `withdrawnCents`, `reinstatedCents`, `feeCents`, `closedAt?`, `policySnapshot Json`, `syncedAt`, `simulated`. Index `[stripeStatus, evidenceDueAt]`.
- `MarketChargebackAllocation`: `id`, `chargebackId`, `subOrderId`, `amountCents`, `sellerShareCents`, `setBy`. Unique `(chargebackId, subOrderId)`.
- `MarketFraudWarning`: `id` (Stripe id), `stripeChargeId`, `orderId?`, `fraudType`, `actionable Bool`, `handledAt?`, `handledBy?`.

**Acceptance criteria**
1. New gateway methods, live and simulated: `retrieveDispute`, `listDisputes`, `saveDisputeEvidence` (**always sends `submit:false`**), `submitDisputeEvidence` (sends `submit:true`), `closeDispute`, `retrieveBalanceTransactionsForDispute`. A unit test asserts the `submit` value of each.
2. `syncChargeback(disputeId)` always re-reads the dispute from Stripe and works from that, so events may arrive late, twice or out of order. Every event in S7 calls it through `claimEvent`.
3. Match on the order charge or the booking balance charge. A dispute on a book or membership charge is marked DONE and ignored. One whose charge has a market `transfer_group` but no order raises an admin alert.
4. Preview has no webhook secret, so an admin "Sync from Stripe" button uses `listDisputes`. The same function runs in cron job `market-chargebacks` as a daily backstop.
5. On open: place a CHARGEBACK hold on every sub-order on the charge (U6). If the order has several sellers, an admin allocates the amount, and holds on sellers with no share are released.
6. Journals, read from the dispute's own balance transactions, with `stripeRef` = the dispute id:
   - Withdrawn: PLATFORM_CASH down by amount and fee; DISPUTE_CLEARING and DISPUTE_EXPENSE up.
   - Reinstated: the reverse for whatever Stripe returned.
   - Lost: DISPUTE_CLEARING clears to SELLER_PAYABLE (seller share, OD10) and DISPUTE_EXPENSE (the rest). **TAX_PAYABLE is not touched (S9).** Commission on the lost amount reverses by M3d's rule.
   - Late win after a loss: compensating journals, never edits.
7. Recovery follows OD11: reserve, then transfer reversal, then negative balance. The default reverses only after a loss or an accepted dispute. A win releases the hold and never reverses.
8. Evidence builder: prefilled from order, tracking, delivery, case messages, booking address match, buyer-terms acceptance (with IP and time) and service dates. The seller adds text by `sellerDueAt`. Files are added in the Stripe Dashboard (C9), and the screen links there. Total text is checked against 150,000 characters.
9. Submit and Accept are SUPER_ADMIN only, each with a confirmation naming the amount and saying it can't be undone (S6). Both refuse when the status no longer allows it or `due_by` has passed.
10. Deadline alerts to admins at OD12's buffer and again 24 hours before `due_by`.
11. An early fraud warning places a FRAUD_WARNING hold and goes to the queue. An admin decides whether to refund; nothing is refunded automatically.
12. `refund.failed` marks the `MarketRefund` as failed, reopens the case and alerts an admin.
13. Extend `reconcile.ts`: a dispute balance transaction for a marketplace charge with no ledger entry is a variance, not `otherStripe` (C4).
14. Buyer order pages say "Your bank is reviewing this payment" and nothing more. Sellers see reason, amount, deadline and outcome.
15. Audit: `market.chargeback.opened|allocated|evidence_saved|submitted|accepted|won|lost|late_win|recovered`. Metadata never includes evidence text.

**Files:** `chargeback-core.ts`, `chargebacks.ts`, `evidence.ts`; edits to `gateway/types.ts`, `gateway/live.ts`, `gateway/simulated*.ts`, `webhook.ts`, `reconcile.ts`, `reconcile-core.ts`, `cron.ts`, `vercel.json`; pages, schema, tests.

**Routes for `marketRoutes`:** `/admin/market/chargebacks`, `/admin/market/chargebacks/[id]`, `/account/seller/chargebacks`, `/account/seller/chargebacks/[id]`, `/api/admin/market/chargebacks`, `/api/admin/market/chargebacks/sync`, `/api/admin/market/chargebacks/[id]`, `/api/admin/market/chargebacks/[id]/allocate`, `/api/admin/market/chargebacks/[id]/evidence`, `/api/admin/market/chargebacks/[id]/submit`, `/api/admin/market/chargebacks/[id]/accept`, `/api/admin/market/fraud-warnings/[id]`, `/api/market/seller/chargebacks/[id]/evidence`.

**Tests:** `market-chargebacks.test.mjs` (out-of-order and repeated events; partial, over-charge and second dispute; partial refund then full dispute; two-seller allocation conserves cents; tax untouched; reversal failure; late win; unknown status). Simulated-gateway e2e: `market-chargebacks.spec.ts`. The live test-mode drill is in M5h.

**Owner-only:** OD10-OD12. Add the S7 events to the test-mode webhook endpoint (and to live mode before the pilot). Check the dispute fees and loss-liability setting in the Dashboard. Leave Stripe **Workflows** and **Smart Disputes auto-respond** off, or they could reverse transfers or answer disputes behind the ledger's back.

**Routing:** Opus / Opus, plus a security review of the submit and accept routes.

### SP-M5e: Verified-purchase reviews

**Verdict: APPROVED to build; NEEDS CLARIFICATION on OD13-OD15 before turn-on.** About 18 files. Migration `20261229_market_m5e_reviews`.

**Reads or extends:** `MarketOrderLine`, `MarketSubOrder.status` (M3a/M3c); `Booking.status` (M4c); `MarketListing`, `/market/l/[slug]`, `/market/s/[slug]` (M2); `isSellerSelf()` in `seller-access.ts`.

**Models**
- `MarketReview`: `id`, `orderLineId @unique`, `listingId`, `sellerId`, `authorUserId?` (set null on account deletion), `authorLabel`, `rating` (check 1-5), `title?`, `body @db.Text`, `status` {PENDING, PUBLISHED, REJECTED, REMOVED}, `moderationCode?`, `moderationNote?`, `moderatedBy?`, `moderatedAt?`, `editedAt?`, `simulated`. Indexes `[listingId, status]`, `[sellerId, status]`.
- `MarketReviewReply`: `id`, `reviewId @unique`, `sellerId`, `authorUserId`, `body`, `status`, moderation fields.

**Acceptance criteria**
1. Eligibility is decided on the server from the order line. One review per line. "Verified purchase" is never set by hand.
2. A SellerMember of that seller can't review it. Blocked attempts are audited, matching the no-self-commission approach.
3. **Moderation is blind to sentiment.** Rejection needs a code from a fixed list: personal information, abusive or obscene, discriminatory, clearly false or misleading, suspected fake, unrelated. There is no "negative" code. The queue doesn't sort or filter by rating. This follows the withholding grounds in [16 CFR 465.7](https://www.law.cornell.edu/cfr/text/16/465.7). FNO's compliance with the rule as a whole has not been reviewed by counsel.
4. The admin page shows rejection rate by star rating, so a skew is visible.
5. Sellers can reply or report a review. They can't hide or delete one.
6. Averages count PUBLISHED reviews only and always show the count. Structured data includes `aggregateRating` only when at least one review is published.
7. Reviews from simulated orders never appear publicly outside Preview.
8. The author label is first name and last initial, set at submission.
9. A review request (notification and email) goes out once per line after completion, to every eligible buyer regardless of case history. Nothing is offered in return.
10. Rate limit: 10 per user per day. Plain text only, escaped, no links.

**Routes for `marketRoutes`:** `/account/market-reviews`, `/admin/market/reviews`, `/api/market/reviews`, `/api/market/reviews/[id]`, `/api/market/listings/[id]/reviews`, `/api/market/seller/reviews`, `/api/market/seller/reviews/[id]/reply`, `/api/market/seller/reviews/[id]/report`, `/api/admin/market/reviews`, `/api/admin/market/reviews/[id]/moderate`.

**Tests:** `market-reviews.test.mjs` (eligibility edges, self-review, refunded line still eligible, average with none). Scoped e2e: `market-reviews.spec.ts`.

**Owner-only:** OD13-OD15; review guidelines wording.

**Routing:** Sonnet / Sonnet.

### SP-M5f: Listing reports and credential badges

**Verdict: NEEDS CLARIFICATION (OD18, OD19 before build; OD16 before turn-on).** About 18 files. Migration `20261229_market_m5f_reports_credentials`.

**Reads or extends:** `MarketListing`, `MarketCategory`, `ServiceListingDetail` (M2a); force-unpublish (M2c); listing and seller pages (M2d); `ProviderApplicationDetail` (prefill only, C8).

**Models**
- `MarketListingReport`: `id`, `listingId`, `reporterUserId?`, `reason` {PROHIBITED, COUNTERFEIT, UNSAFE, MISLEADING, IP_CLAIM, OTHER}, `details`, `status` {OPEN, ACTIONED, DISMISSED}, `resolvedBy?`, `resolvedAt?`, `resolution?`. Partial unique: one open report per user and listing.
- `MarketSellerCredential`: `id`, `sellerId`, `kind` {LICENSE, INSURANCE}, `status` {SUBMITTED, VERIFIED, REJECTED, EXPIRED, REVOKED}, `issuer`, `referenceLast4?`, `jurisdiction?` (state), `expiresAt?`, `checkedSource?`, `checkedNote?`, `verifiedBy?`, `verifiedAt?`. Full license and policy numbers are not stored.
- `MarketCategory.requiresCredential Json?` (OD19).

**Acceptance criteria**
1. "Report this listing" on every listing page: signed in, reason required, 10 per day. The reporter gets an acknowledgement. The seller never learns who reported.
2. `/admin/market/reports` groups by listing. Actions: dismiss, or unpublish through M2c. UNSAFE and IP_CLAIM go to the top. No automatic hiding by default (OD16).
3. IP claims are a queue item only. This is **not** a DMCA process. A designated agent and notice procedure are outside M5; tell the owner.
4. A seller OWNER submits a credential. An admin records what they checked, where and when, before it can be VERIFIED.
5. Badges show only for VERIFIED and unexpired records, only on service listings and the seller page, and say what was checked: "License checked 12 Jan 2027, TX". No "certified", "guaranteed" or "background checked".
6. A license badge applies only in its own state. Listings serving other states say so.
7. The daily job `market-credentials` (plus "Run now") expires records and warns the seller 30 and 7 days before. Expiry also applies at read time, so a missed job can't leave a stale badge.
8. For a category that requires a credential, submit and booking are refused without a valid one. Existing bookings are flagged to an admin, not cancelled.
9. Audit: `market.report.*`, `market.credential.submitted|verified|rejected|expired|revoked`.

**Routes for `marketRoutes`:** `/admin/market/reports`, `/admin/market/credentials`, `/account/seller/credentials`, `/api/market/listings/[id]/report`, `/api/market/seller/credentials`, `/api/admin/market/reports`, `/api/admin/market/reports/[id]`, `/api/admin/market/credentials`, `/api/admin/market/credentials/[id]/verify`, `/api/admin/market/credentials/sweep`.

**Tests:** `market-credentials.test.mjs` (expiry boundary in the seller's time zone, wrong state, revoked), `market-reports.test.mjs` (duplicates, priority). Scoped e2e: `market-trust.spec.ts`.

**Owner-only:** OD16, OD18, OD19; who does the checking; badge and prohibited-items wording.

**Routing:** Sonnet / Sonnet.

### SP-M5g: Seller scorecards and overdue orders

**Verdict: APPROVED to build; NEEDS CLARIFICATION on OD20, OD21 before turn-on.** About 14 files. Migration `20261229_market_m5g_scorecards`.

**Reads or extends:** order and sub-order timestamps (M3a/M3c), `Booking` (M4), `MarketCase`, `MarketChargeback`, `MarketReview`, `MarketRefund`.

**Model:** `MarketSellerScorecard`: `id`, `sellerId`, `periodStart`, `periodEnd`, `ordersCounted`, `metrics Json` (numerator and denominator for each), `computedAt`. Unique `(sellerId, periodStart, periodEnd)`. Recomputing replaces the row; the source records stay the truth.

**Acceptance criteria**
1. Pure `scorecard-core.ts`. Proposed definitions, for OD20:
   - Defect rate: lines with a case resolved for the buyer, or a lost non-fraud chargeback, ÷ lines completed. A line counts once.
   - Late shipment: shipped after `paidAt` + handling days ÷ shipped.
   - Response time: median hours to first seller reply on a case.
   - Seller cancellation: seller-cancelled ÷ paid.
   - Rating: published average and count.
2. Every number shows its numerator, denominator and period, and links to the records behind it. Below the minimum sample it says "Not enough orders yet".
3. Admin sees all sellers at `/admin/market/scorecards`. Sellers see only their own. Nothing is public.
4. No automatic change to tier, reserve, visibility or status. The admin page links to those actions.
5. The overdue-order queue lists paid sub-orders past handling time. If OD21 turns on auto-cancel, the sweep uses the seller-cancel refund path from M3d, after a warning, and never after a tracking number exists.
6. A counter per seller for 12-month sales count and gross on physical goods, with a warning at 75% of the INFORM thresholds. The thresholds are configuration. The text says "check whether this applies", not that it does.
7. Rolling 90-day period by default, computed by `market-scorecards` (nightly) and "Run now". Simulated orders are excluded unless everything is simulated, and then it's badged.

**Routes for `marketRoutes`:** `/admin/market/scorecards`, `/admin/market/scorecards/[sellerId]`, `/admin/market/overdue`, `/account/seller/performance`, `/api/admin/market/scorecards`, `/api/admin/market/scorecards/run`, `/api/admin/market/overdue`.

**Tests:** `market-scorecard.test.mjs` (zero denominators, one line with both a case and a chargeback, minimum sample, period edges). Scoped e2e: `market-scorecards.spec.ts`.

**Owner-only:** OD20, OD21.

**Routing:** Sonnet / Sonnet.

### SP-M5h: Runbook, drills, reconciliation history and launch gate

**Verdict: NEEDS CLARIFICATION (OD22, OD23).** About 18 files. Migration `20261229_market_m5h_gate`.

**Reads or extends:** `reconcileLedger` (M1d/M3d/M5d), `staticReadiness` and `runReadinessProbes`, `flags-core.ts` (`refuseFlagChange`), `Seller` Connect fields, `MarketDocument`, `SiteHeader`.

**Models**
- `MarketReconcileRun`: `id`, `day @unique`, `environment`, `from`, `to`, `matched`, `varianceCount`, `totalVarianceCents`, `unbalancedCount`, `incomplete Bool`, `simulatedSkipped`, `report Json`, `ranBy`.
- `MarketDrillRun`: `id`, `drill`, `environment`, `result` {PASS, FAIL}, `orderRef?`, `notes`, `ranBy`, `ranAt`.
- `MarketGateSignoff`: `id`, `item` (1-6), `environment`, `status` {SIGNED, WITHDRAWN}, `evidence @db.Text`, `autoCheck Json`, `signedBy`, `signedAt`. Append-only; the latest row per item counts.

**Acceptance criteria**
1. The cron job `market-reconcile` runs nightly for the previous full UTC day and stores a run. A failed or incomplete run counts as *not clean*, never as zero variance. "Run for a day" covers Preview, where cron is off.
2. `docs/market/RUNBOOK.md` covers, with exact clicks, who is allowed to act, and what the ledger should show: full and partial refund; failed refund; return; protection claim; inquiry; chargeback from open to win, loss and late win; early fraud warning; failed reversal and negative seller balance; pausing payouts; suspending a seller who has open orders; hiding the storefront; a reconciliation variance; rollback. It contains no invented policy: it points to the policy screen.
3. Rollback steps, in order: turn off checkout and booking, hide the storefront, pause payouts if needed, then redeploy the recorded target. Never roll back a market migration. Webhooks and existing-order pages must keep working throughout (U5).
4. `/admin/market/drills` records the drill matrix below.
5. `/admin/market/launch-gate` shows the six items, the automatic evidence for each, and a SUPER_ADMIN sign-off with an evidence note.
6. **Enforcement.** On production, `market.checkoutEnabled`, `market.bookingEnabled` and `market.headerLink` can't be turned on unless all six items are signed there. This extends `refuseFlagChange`. `FNO_MARKET_PROD_UNLOCK` stays as the separate outer lock.
7. Header link: `SiteHeader` shows "Fixer Market" only when `market.headerLink` is on and `isMarketEnabled()` is true. The market pages enter `sitemap.xml.tsx` and drop `noindex` on the same condition.
8. Every `market.policy.*` value the enabled features need must be set, or item 4 shows red.

**Pilot launch gate: what the system can check, and what it can't**

| # | Gate item (§8) | Automatic evidence | Owner confirms |
|---|---|---|---|
| 1 | Test-mode end-to-end run for goods and a booking, with refund and cancellation | Drills D1-D4 passed in real test mode. Simulated passes don't count | Signs |
| 2 | Zero variance for the test period | OD23 consecutive clean runs | Signs |
| 3 | Live Connect and Stripe Tax on; tax registrations reviewed for ship-to states | Readiness probes on production; key mode is live | Tax registration review (owner's responsibility) |
| 4 | Seller agreement and buyer terms published, versioned and accepted | Published versions exist; every pilot seller accepted the latest; checkout records acceptance | Wording is final |
| 5 | Rollback plan: hide flag, pause payouts, recorded target | Both switches tested by drill D11; target field filled in | Target is correct |
| 6 | Each pilot seller finished Connect with a verified payout account | `stripeDetailsSubmitted`, `stripeTransfersActive`, no requirements due, not simulated, refreshed in the last 24 hours | Pilot list is correct |

Preview and production have separate databases. Items 1 and 2 are proven in Preview, so the production sign-off records a link or reference to that evidence, typed by the owner.

**Drill matrix (Preview, Stripe test mode)**

| Drill | Scenario | Must show |
|---|---|---|
| D1 | Two-seller goods order, paid and paid out | Each seller, FNO and the referrer correct; reserve held |
| D2 | Partial, then full refund after payout | Every cent back; reserve used first |
| D3 | Booking: deposit, completion, balance, release | Both charges reconciled |
| D4 | Booking cancelled before and after the cutoff; no-show | Ledger settles each way |
| D5 | Return case, approved | Refund only after receipt; only that seller held |
| D6 | Protection claim with too little seller money | OD7 split posted |
| D7 | Not-received chargeback, `winning_evidence` | Funds returned, hold released, no reversal |
| D8 | Not-received chargeback, `losing_evidence` | Recovery per OD10/OD11, tax unchanged |
| D9 | Inquiry: one fully refunded, one escalated | Refund allowed, then refused once it escalates |
| D10 | Early fraud warning | Hold and queue item, no automatic refund |
| D11 | Hide storefront and pause payouts with open orders | Buyers still see orders and cases; nothing pays out |
| D12 | Replay every webhook from D7 and D8 | No change |

**Routes for `marketRoutes`:** `/admin/market/launch-gate`, `/admin/market/drills`, `/api/admin/market/launch-gate`, `/api/admin/market/launch-gate/sign`, `/api/admin/market/drills`, `/api/admin/market/reconcile-runs`.

**Tests:** `market-gate.test.mjs` (one missing sign-off refuses the flag; a withdrawn sign-off counts as missing; an incomplete run breaks the streak; a Preview sign-off doesn't unlock production). Scoped e2e: `market-launch-gate.spec.ts`, plus header link absent by default.

**Owner-only:** run D3 and D7-D10 with real test cards and two onboarded test sellers; turn on live Connect and Stripe Tax; review tax registrations; add the live webhook endpoint and events; approve wording; name pilot sellers (O5); answer the tax-exempt question; sign the gate. Setting `FNO_MARKET_PROD_UNLOCK` is M6, not M5.

**Routing:** Opus / Opus (it controls the production lock).

### Routing summary

| Sprint | fno-sprint | fno-test |
|---|---|---|
| M5a | Opus | Opus |
| M5b | Opus | Opus |
| M5c | Opus | Opus |
| M5d | Opus | Opus |
| M5e | Sonnet | Sonnet |
| M5f | Sonnet | Sonnet |
| M5g | Sonnet | Sonnet |
| M5h | Opus | Opus |

## 4. What can't be tested in Preview

| Gap | Build-around |
|---|---|
| No webhook secret until the owner adds one | "Sync from Stripe" for chargebacks; the same functions the webhook calls |
| Cron disabled | "Run now" for each new job: `market-cases`, `market-chargebacks`, `market-credentials`, `market-scorecards`, `market-reconcile` |
| Reserve and window timing | Pure functions take `now`; e2e uses seeded dates. No clock override in the app |
| Real bank decisions and 60-75 day reviews | Test evidence values (S11) |
| Real recovery from a seller's bank account | Can't be tested. Forced reversal failure in the simulated gateway |
| Email simulated | Assert on `Notification` rows |

## 5. Out of scope for M5

DMCA agent and takedown procedure; product recalls; INFORM identity verification and disclosures; identity and background-check badges; private file uploads; automatic tier changes or penalties; seller appeals; Smart Disputes; carrier tracking; shipping labels. §6 mentions several of these, but the M5 row does not include them.

## 6. Before dispatching

1. Get explicit owner authorization for M5.
2. Fold U1-U7 into the M2-M4 sprints. U1 and U5 matter most.
3. Re-check every M2-M4 name in this file against the real code after M4c.
4. Open decisions: the owner authorized M5 on 2026-12-25 without answering them, so each one is settled as a build assumption in `APPROVED_RULES.md`, section "M5 build assumptions (2026-12-25)". Approved rules win (90-day protection window, 48-hour seller response, seller pays a lost dispute); every other decision uses the recommended default above. Each is marked "owner to confirm", and each policy value stays unset in the database until a Super Admin saves it on `/admin/market/policy`.
5. Order: M5a → M5b → M5c → M5d → M5g → M5h, with M5e and M5f any time after M5a and before M5g.
6. Run `fno-verify` scoped to `market-*` specs only. Never push to `main`.
