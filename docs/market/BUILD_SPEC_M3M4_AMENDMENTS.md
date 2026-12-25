# Fixer Market M3-M4 amendments (2026-12-24)

Read with `BUILD_SPEC.md` (SP-M3a to SP-M4c, sections 2 and 3). Precedence: `APPROVED_RULES.md`, then this file, then `BUILD_SPEC.md`. Checked against code at commit 7a155ce; SP-M2d was still being built, so re-check its file names. "AC" numbers are those in `BUILD_SPEC.md`; anything not mentioned stands.

**Verdict: NEEDS CLARIFICATION**, but not for the first sprints.

| Sprint | Verdict | Waiting on |
|---|---|---|
| M3a, M3b, M3c | APPROVED as amended | nothing; defaults in section 5 apply |
| M3d | APPROVED as amended, except paying affiliates | Q1 |
| M4a | APPROVED as amended | nothing |
| M4b | NEEDS CLARIFICATION | Q2 |
| M4c | NEEDS CLARIFICATION | Q3, Q4 |

## 0. Errors in the spec that would have broken the build

1. **A Checkout Session can't last 7 days.** Stripe allows 30 minutes to 24 hours [S1]. M4c item 1 is impossible as written. The "link" must be our own booking page, which starts a new session each time (M4c below).
2. **The migration names sort too early.** The latest is `20261228_market_m2c_moderation`. Use `20261229_market_m3a_orders`, `20261229_market_m3d_payouts`, `20261229_market_m4a_booking`. M5's `20261229_market_m5*` names still sort after these.
3. **Releasing stock on a timer can lose a paid order.** The buyer may pay just before the reservation is released. Close the Stripe session first (M3a AC7).
4. **The processing fee is often not known at payment time.** Stripe's default capture is asynchronous, so the balance transaction can be null for up to an hour [S2]. `retrievePaymentIntentFees` throws a plain `Error` then. The "fee pending" path is normal, not an edge case.
5. **Seller transfers can exceed the charge.** All transfers sharing a `source_transaction` must add up to no more than the charge [S3]. An FNO-funded discount larger than fee plus processing breaks that (20% off $50: buyer pays $40, seller is owed about $41).
6. **`resolveSellerTerms()` ignores CATEGORY and PRODUCT terms.** It is for the seller page. Using it at checkout would silently charge the wrong rate.
7. **`setVariantStock`-style SQL needs brackets.** The spec's `WHERE stockQty IS NULL OR ...` without an `id = ... AND (...)` would update every unlimited variant.
8. **`BUILD_SPEC.md` puts the stock decrement in M3c but says "at payment".** It belongs in M3b.

## 1. Shared design (all seven sprints)

### 1.1 One table for payments (replaces U1's two columns)

An order can have more than one charge. Instead of storing Stripe ids on `MarketOrder` and again on `Booking`, add in **M3a**:

`MarketPayment`: `id`, `orderId`, `kind` {FULL, DEPOSIT, BALANCE}, `attempt Int`, `status` {OPEN, PAID, EXPIRED, CANCELED}, `amountCents` (expected before tax), `taxCents`, `totalCents`, `stripeCheckoutSessionId? @unique`, `stripePaymentIntentId? @unique`, `stripeChargeId? @unique`, `processingFeeCents?` (null = pending), `refundedCents @default(0)`, `simulated`, `expiresAt`, `paidAt?`. Unique `(orderId, kind, attempt)`. Partial unique index: one OPEN payment per order.

- Remove `stripeCheckoutSessionId`, `stripePaymentIntentId`, `stripeChargeId` from `MarketOrder`. Remove `balanceSessionId` from `Booking`.
- Refunds, transfers and disputes always name a payment. A transfer uses *that payment's* charge as `source_transaction`.
- `BUILD_SPEC_M5.md` M5d item 3 should match on `MarketPayment.stripeChargeId`, not `Booking.balanceChargeId`.

### 1.2 The ledger says what a seller is owed (solves U4)

- `owedCents(subOrder)` = minus the sum of its SELLER_PAYABLE entries. `payableNow({owedCents, inFlightCents, heldBackCents})` is pure, in `payout-core.ts`; M5a later supplies `heldBackCents`.
- Drop `transferredCents` and `stripeTransferId` from `MarketSubOrder`. `sellerNetCents` stays as a display figure and is never used to decide a payout.
- **R9 netting:** a journal `offset:<id>` of type ADJUSTMENT moves SELLER_PAYABLE from the sub-order in credit to the one in debt. Same seller, same account, balanced.

### 1.3 Journals

Debits positive, credits negative, no zero entries. Replaying an id with different entries throws, so never put a value that may arrive later in an earlier journal.

| Journal id | Entries | `stripeRef` |
|---|---|---|
| `order:<id>:pay:<paymentId>` | PLATFORM_CASH +total; SELLER_PAYABLE -(goods + shipping - fee); PLATFORM_REVENUE -fee; TAX_PAYABLE -tax; DISCOUNT_EXPENSE +discount | charge, on the cash entry |
| `order:<id>:processing:<paymentId>` | PLATFORM_CASH -fee; SELLER_PAYABLE + or PROCESSING_EXPENSE + per `processingPaidBy` | charge |
| `transfer:<marketTransferId>` | SELLER_PAYABLE +n; PAYOUT_CLEARING -n | transfer |
| `refund:<marketRefundId>` | REFUND_CLEARING -(refunded incl. tax); SELLER_PAYABLE +(paid share + discount share - fee share); PLATFORM_REVENUE +fee share; TAX_PAYABLE +tax share; DISCOUNT_EXPENSE -discount share | refund |
| `refund:<marketRefundId>:waiver` | PROCESSING_EXPENSE +n; SELLER_PAYABLE -n | none |
| `reversal:<id>` | PAYOUT_CLEARING +n; SELLER_PAYABLE -n | reversal |

If `memberDiscountFundedBy` is SELLER in the snapshot, the discount goes to SELLER_PAYABLE instead of DISCOUNT_EXPENSE (R12).

**Required test, scope doc §3.3:** list 5000, shipping 1000, discount 500, processing 190, commission 250. Seller owed 5060. Full refund after payout: refund 5500, reversal 5060, commission 250 back, seller owes 190 (R8). With the waiver, seller owes 0 and FNO carries 190.

### 1.4 Approved rules as Settings

Keys (`market.` keys are already refused by the general settings API): `market.rules.` + `autoDeliveryDays` 14, `payoutDelayDays` 7, `payoutCadence` `weekly:MON`, `newSellerDelayDays` 14, `newSellerPeriodDays` 90, `reservationMinutes` 30, `balanceDueDays` 7, `serviceReleaseDays` 7, `cancelFreeHours` 48.

- The M3a migration inserts these rows with `ON CONFLICT DO NOTHING`. Code holds the validators, not fallback values. A missing or invalid value stops the job that needs it with a clear admin message.
- `rules-core.ts` (pure) and `rules.ts`; `GET/POST /api/admin/market/rules`, Super Admin to change, audited in the same transaction as `market.rule.changed` (copy `flags.ts`). Form on `/admin/market`. `reservationMinutes` can't go below 30.
- **Two sources exist for the payout delay.** `CommercialTerms.payoutDelayDays` is already built. The order's snapshot wins when set; otherwise the Setting applies.
- **R7:** for a NEW-tier seller under `newSellerPeriodDays` old, delay = the larger of that value and `newSellerDelayDays`. It is 14 in total, not 7 + 14. This settles M5's OD3. `holdDaysNewSeller` stays unused.
- The delay is worked out once, when delivery is recorded, and stored in `payoutEligibleAt`. Later promotions or setting changes don't move it.
- Use `autoDeliveryDays`, never `returnWindowDays`, for auto-delivery (U2).

### 1.5 Turning the market off (U5)

- New sales (cart, quote, checkout, booking, slots) follow the flags. Existing orders, seller fulfilment, refunds, webhooks and sweeps don't.
- `sellerRequest()` and `loadSellerPage()` call the market gate today. Add an `existingRecords: true` option that skips only that check. Add `participant.ts` with `requireOrderBuyer()` and `requireSubOrderSeller()`.
- With the market off, the buyer and seller order lists return 404 to anyone with no orders.
- **`FNO_MARKET_PROD_UNLOCK` is not a safe off switch once orders exist.** `selectGatewayKind()` throws in live mode without it, which stops refunds, payouts and finalizing. Roll back with `market.enabled`. Say so in the admin banner.
- Sweeps look for work *before* calling `getGateway()`. Otherwise the daily job fails on production, where the mode defaults to "test" with a live key.
- Every money action compares `order.simulated` with `gateway.kind` and refuses a mismatch.

### 1.6 Gateway additions

M3a: `createCheckoutSession`, `expireCheckoutSession`, `listCheckoutLineItems`. Extend `CheckoutSessionInfo` with `url`, `mode`, `currency`, `amountTaxCents`, `amountDiscountCents`, `shipping`. Add typed `FeesPendingError`.
M3d: `listRefunds({paymentIntentId})`; add `metadata` to `TransferInfo` and `RefundInfo`; make the simulated reversal type `transfer_refund`, which is Stripe's name [S4].

All idempotency keys come from `idempotencyKeyFor(kind, id, n?)`. `kind` is lowercase letters and digits only. **Stripe drops keys after 24 hours [S5]**, so a retry of an unfinished transfer or refund must first look it up by our id in its metadata.

## 2. Amendments by sprint

### SP-M3a: order schema, cart, quote, checkout

**Split it.** With 1.1 to 1.6 it passes the 24-file ceiling. **M3a-1:** migration, Settings, gateway, `pricing.ts`, terms resolver. **M3a-2:** cart, quote, checkout, reservations.

**Schema**
- `MarketOrder`: drop Stripe ids (1.1); add `reviewReason String?` for the admin queue. `transferGroup` = `mkt_` + random id.
- `MarketSubOrder`: drop `transferredCents`, `stripeTransferId`, `payoutHold`. Add `fixedFeeCents`, `shippingDiscountCents`, `shippingRefundedCents`, `shippingProfileSnapshot Json?`, `handlingDays?`, `deliveredBy?` {BUYER, AUTO, ADMIN}, `canceledAt?`, `canceledBy?`.
- `MarketOrderLine`: add `fixedFeeShareCents` (largest remainder, so refunds return it exactly). `processingFeeCents` is nullable. `platformFeeCents` excludes the fixed share, because commission is capped at the line fee.
- `MarketPayoutHold` **now, not in M5a (U3)**: `id`, `subOrderId`, `sellerId`, `reason` {MANUAL, CHARGEBACK, SELLER_REVIEW}, `refId @default("")`, `note?`, `placedBy`, `placedAt`, `releasedAt?`, `releasedBy?`. Partial unique `(subOrderId, reason, refId)` where unreleased. M5a adds CASE and FRAUD_WARNING.
- `Seller.activatedAt DateTime?`, set when a seller first becomes ACTIVE; backfill ACTIVE and SUSPENDED sellers from `createdAt`. Needed for R7.
- Foreign keys from `MarketLedgerEntry` and `MarketDocumentAcceptance` must be `ON DELETE RESTRICT`: both tables refuse updates, so `SET NULL` would fail. Variant and listing keys on order lines are also RESTRICT.

**Acceptance criteria**
- **AC1:** the fixed fee is split across lines. Refuse a quote where the seller's net before processing would be negative.
- **AC2:** also refuse: seller test accounts on production; `seller.stripeSimulated` that doesn't match the gateway; a closed category or parent; a missing shipping profile (the go-live gate requires one, but profiles can change). Add up repeated variants first. Free shipping is judged on the seller's goods before discount, per profile. If a seller's items use several profiles, charge each profile once.
- **AC4, terms:** new `resolveLineTerms({seller, listing, at})` with all five scopes: GLOBAL, CATEGORY, TIER, SELLER, PRODUCT. Refuse a snapshot with `commissionFundedBy: "SELLER"`, even though terms entry already refuses it.
- **AC4, stock:** add `reserveVariantStock`, `releaseVariantStock` and `consumeVariantStock` to `listing-stock.ts`, using `reservedQty`, one statement each, in variant-id order to avoid deadlocks. Zero rows rolls back the whole order with 409.
- **AC4, session:** `expires_at` = now + `reservationMinutes` + 60 seconds, because exactly 30 minutes can arrive under Stripe's minimum. Use `customer_email`, not the shared Stripe customer. Turn adaptive pricing off to stay in USD. Put our line id in `product_data.metadata`. Metadata: `marketOrderId`, `marketPaymentId`, `userId`.
- **AC4, totals:** at most 20 lines plus shipping lines, under Stripe's 100 [S1].
- **AC5:** a coupon applies to the whole session, so it also discounts shipping lines. Record that share in `shippingDiscountCents` (Q7). Refuse a code that brings the total to zero: there would be no charge to pay sellers from.
- **AC6:** add `latestBuyerTerms()` and `acceptBuyerTerms()` beside the seller versions in `documents.ts`, checking `bodyHash`. The row needs `orderId`. A null `sellerId` means repeat rows are allowed, which is what we want: one per order.
- **AC7:** for each overdue OPEN payment: retrieve the session; if paid, finalize; if open, expire it; only then release stock and mark the order EXPIRED. If Stripe can't be reached, leave it reserved and report it. A payment with no session id is released after 10 more minutes.
- **AC10:** the trigger also protects `platformFeeCents`, `fixedFeeShareCents`, `quantity`, `listingId` and `variantId` on lines, and `sellerId` and `shippingProfileSnapshot` on sub-orders.

**Tests:** §3.3 numbers; five-scope terms; two profiles for one seller; last unit bought by two carts at once; release when Stripe says paid, open, expired and unreachable; missing Setting; 20% discount on a no-shipping item.

### SP-M3b: finalize, webhook, order views

- **AC1:** signature is `finalizeMarketPayment(gateway, sessionId)`. It always re-reads the session through the gateway. Webhook payloads follow the *endpoint's* API version [S6], and `shipping_details` moved in later versions [S7]. Match lines by our line id, not by price id as books do. Verify our expected pre-tax amounts, then take tax and discount from Stripe.
- **AC1, order of work, one transaction:** lock, flip the payment OPEN to PAID, flip order, sub-orders and lines, `consumeVariantStock` (moved from M3c), payment journal, promo `usedCount`, commission. If the flip changes no row, stop.
- **AC1, late payment:** a paid session on an EXPIRED or CANCELED order posts the normal payment journal, sets `reviewReason`, places a SELLER_REVIEW hold on every sub-order and alerts admins. It doesn't take stock, accrue commission or tell the seller to ship. A Super Admin refunds it through `refund.ts`, with the processing share waived because the seller did nothing wrong.
- **AC1, promo use limits (settled 2026-12-25):** checkout already holds the use. An OPEN, unexpired payment counts against `maxUses` together with `usedCount`, and the hold ends when the payment closes or is paid. M3b increments `usedCount` once, inside the transaction that first flips the payment to PAID. It finalizes even if the code is at its limit by then, because the buyer has already paid. Take the locks in checkout's order: option stock first, then the `PromoCode` row.
- **AC2:** `settleProcessingFee(paymentId)` posts the second journal. It is called right after finalize, on `charge.updated`, on viewing the order in admin, and by the payout sweep. No payout before it has run.
- **AC4:** call `accrueLineCommission` exactly once per line, only inside the successful flip. It isn't a full replay guard: blocked and zero results are evaluated again. Pass `platformFeeCents` as `feeCents` and the snapshot's `commissionCapBps`.
- **AC5, claims:** decide whether an event is ours *before* claiming. Charge events carry a charge: match `MarketPayment`, else a `transfer_group` starting `mkt_`. Book and membership events are neither claimed nor changed. `claimEvent` returns `{state, claimedAt}`. `already_done` answers 200. `in_progress` answers 409 so Stripe retries. Pass `claimedAt` to `completeEvent` and `failEvent`.
- **AC5, events:** `checkout.session.completed`, `.expired`, `charge.updated`, `charge.refunded`, `refund.failed`, `charge.dispute.created`. If a refund or dispute arrives before finalize, finalize first.
- **AC5, disputes (U6):** place a CHARGEBACK hold, `refId` = dispute id, on **every** sub-order on that charge. This moves here from M3d.
- **AC5, refunds:** a refund we didn't start (Stripe Dashboard) sets `reviewReason` and holds the order. It isn't allocated automatically.
- **AC6 and AC7:** use the 1.5 guards. The page works with the market off.
- **AC9:** "Simulate payment" stores a simulated session, line items, intent and charge that the normal finalize reads. It includes a "fee pending" option.
- Never put the shipping address in audit rows or emails. Sellers see it only for their own paid sub-orders.

**Tests:** same event twice and two at once; webhook and success page together; fee pending then settled; late payment; dispute on a two-seller order holds both; a book event isn't claimed; one blocked line and one paid line; ledger sums to zero for every case.

### SP-M3c: seller fulfilment

- **AC2:** no Cancel button yet. It ships in M3d with the refund path. PAID to SHIPPED directly is allowed and also sets `acceptedAt`.
- **AC3 (R3):** carrier and tracking number are required by the server *and* by a database check: no `shippedAt` without both. Carrier from a list plus "Other" with a name. The seller can correct tracking until delivery; each change is audited. Remove the stock sentence (now in M3b).
- **AC4 (R4):** `market.rules.autoDeliveryDays` only. `runAutoDelivery({now, limit})` is its own function. It skips sub-orders with an active hold.
- **AC5 (R5, R7):** as in 1.4. Buyer "received" starts the wait; it doesn't skip it.
- **AC1:** OWNER, MANAGER and STAFF may ship, but `sellerRequest()` requires MANAGER for writes. Add a `minRole` option.
- A SUSPENDED seller can still ship orders already paid (Q5). Pass `statuses: ["ACTIVE", "SUSPENDED"]` on these routes only.

**Tests:** ship without tracking refused by API and database; day 13 and day 14; 7, 14 and promoted-seller delays; STAFF ships but can't edit listings; market off, seller still ships; another seller gets 404.

### SP-M3d: payouts, refunds, reconciliation

**Split it.** **M3d-1:** transfers, refunds, holds, console. **M3d-2:** affiliate payment, reconciliation.

**Schema:** `MarketTransfer` adds `paymentId`, `usesSourceCharge Bool`, `failure?`; status {PENDING, SENT, FAILED}. `MarketTransferReversal`: `id`, `transferId`, `refundId?`, `amountCents`, `stripeReversalId?`, `status`. `MarketRefund` adds `paymentId`, `subOrderId?`, `shippingCents`, `taxCents`, `status`, `nonce @unique`, `processingWaived Bool`, `waiverReason?`, `allocation Json`.

**Payouts (AC1, AC2)**
- Selection: DELIVERED or COMPLETED, eligible, no unreleased hold, fee settled, seller ACTIVE with transfers on, `payableNow > 0`. Not `transferredCents < sellerNetCents`.
- **R6:** the daily job runs auto-delivery every day, and transfers only when the cadence is due. Due means the latest scheduled Monday (UTC) is after `market.payout.lastSweepAt`, so a missed Monday catches up. "Run now" ignores the cadence, needs a Super Admin and is audited.
- Offset debts first (1.2), then transfer.
- **Over the charge limit:** send up to what is left on the charge with `source_transaction`; send the rest as a second transfer without it. If the balance is short, that one stays FAILED, is shown to admins and is retried next sweep.
- The job does **not** stop when `market.enabled` is off. AC7's last sentence is removed.

**Refunds (AC3, AC4)**
- `src/lib/market/refund.ts` holds all logic; routes only call it. Steps are recorded and resumable: refund row, Stripe refund, journals, commission, reversal.
- Input is an amount per line (before tax) and per-seller shipping, up to what the buyer paid. Tax follows in proportion. Fee, fixed share, discount and commission each use `refundReversalDelta` over the *paid* amount.
- **R8:** the processing fee isn't returned. No SELLER_PAYABLE credit is posted for it. The waiver is Super Admin only, needs a reason, posts its own journal and audits `market.refund.processing_waived`. If the snapshot says PLATFORM pays processing, there's nothing to waive.
- Unsent money just reduces what's owed. Sent money is reversed up to the amount sent. A reversal needs enough balance in the seller's account [S3]; what can't be reversed stays as debt (R9).
- A card refund can stay `pending` or fail later [S8]. Store the status. `refund.failed` alerts an admin; M5d adds the full handling.
- Refuse a refund while the charge has an open dispute.
- Seller cancel before shipping refunds that seller's part only, including shipping, and puts the stock back. R13's "Super Admin only" covers discretionary refunds, not this one or R15's.

**Commission**
- New `reverseLineCommission(tx, {lineId, refundId, amountCents})`. `changeMarketCommission("reverse")` only does the whole line. Partial: lower the mirror row's `commissionAmount` and add a note. Full: status REVERSED.
- If the mirror row is already PAID, leave it and add an APPROVED row with a negative amount, `sourceType: "REVERSAL"`, `sourceRef` = `<lineId>:<refundId>`. Check the totals on the four commission pages.
- **Pay:** the admin route refuses marketplace rows today (`market_commission_payout`). Once Q1 is answered, replace that with `payMarketCommission()`: re-run the self-commission check, move APPROVED to PAID, post COMMISSION_PAYABLE +n. A manual payment needs new enum values `EXTERNAL_PAYMENTS` (account) and `COMMISSION_PAYOUT` (type), in their own migration. Using PLATFORM_CASH would show as a `no_stripe_ref` variance.

**Holds (AC5, AC6):** `placePayoutHold()` and `releasePayoutHold()` are the only writers. Releasing MANUAL never releases CHARGEBACK.

**Reconciliation (AC8, closes C11)**
- A `transfer_refund` transaction with no ledger entry is reported as `missing_in_ledger`, not `otherStripe`.
- Date edges: for every item that doesn't match on the first pass, load its full history from both sides and compare again. Within `MAX_LOOKUPS`; over it, `incomplete`.
- Every PLATFORM_CASH, PAYOUT_CLEARING and REFUND_CLEARING entry carries its Stripe id. Enforce this in `postJournalWith` for non-simulated entries.
- Reports leave out `isTest` sellers through `isRealSeller`.

**Tests:** section 1.3's example with and without waiver; three partial refunds equal one full refund, to the cent; refund before payout, after payout, and with a failed reversal; debt taken from the next payout; crash after Stripe accepted, retried over 24 hours later; transfer over the charge limit; missed Monday; one of two holds released; refund and payment on different days reconcile at zero; a reversal made in the Dashboard is flagged; market off still pays.

### SP-M4a: availability and slots

- `Booking`: remove `balanceSessionId` and `balancePaidAt` (now `MarketPayment`). Add `holdExpiresAt`, `balanceDueAt?`, `conversationId?`, `rescheduleCount @default(0)`, `priceCents`, `timezone` (snapshot of `Seller.timezone`), `cancelFreeHours` (snapshot). Add `UNPAID_BALANCE` and `AWAITING_BALANCE` to `BookingStatus`.
- **AC2:** `btree_gist` is supported on Neon [S9], so the exclusion constraint is required, not optional. The columns are `timestamp(3)` without a zone: use `tsrange`, not `tstzrange`. Constrain PENDING_PAYMENT, CONFIRMED and AWAITING_BALANCE. Expire overdue holds before inserting, or they'd block the slot.
- `AvailabilityException.date` is a date in the seller's zone (`@db.Date`), not a timestamp.
- `cancelFreeHours` on the listing wins; otherwise `market.rules.cancelFreeHours`.
- **AC5:** `serviceAreaMatches` never works out a county. If the listing has COUNTY territories, the form must ask for it.
- Slots need the same checks as checkout: approved listing, ACTIVE seller, `bookingEnabled`. Show times in the seller's zone, with the zone named.

**Tests:** both clock changes; two buyers, one slot, at database level; expired hold frees the slot; lead time; a Saturday exception for a Pacific seller.

### SP-M4b: booking checkout

- **AC1:** deposit = half-up share of the price, as a `MarketPayment` of kind DEPOSIT. The hold follows the M3a AC7 rule: close the Stripe session before freeing the slot.
- **AC2:** the line keeps the full price. Fee earned so far = fee - `proportionKept(fee, price - collected, price)`, so deposit plus balance gives the exact full fee. Commission accrues the same way. `accrueLineCommission` runs once per line and uses `line:<id>:commission`, so it can't post twice: **accrue once, on the deposit, for the deposit's share; add `accrueCommissionTopUp`, with its own journal id, for the balance.** The top-up is the commission on the full price minus what already accrued, so rounding can't drift. Raise the same mirror row unless it is PAID, in which case add a second one.
- A 100% deposit needs no balance payment. A 0% deposit is allowed by the go-live gate today but can't be charged (Q2). Refuse a deposit under Stripe's card minimum.
- Promo codes are refused on bookings until Q8 is answered.
- The deposit is held, not payable, until completion, cancellation or no-show: `payoutEligibleAt` stays null.
- Finalize is the M3b function. No second path.

**Tests:** 1-cent rounding across deposit and balance; 100% deposit; paid just as the hold ends; address outside the area refused at checkout; fee and commission totals match a single full payment.

### SP-M4c: booking lifecycle

- **AC1:** completing sets AWAITING_BALANCE and `balanceDueAt` = now + `balanceDueDays`, and sends the buyer to `/account/bookings/[id]`. "Pay balance" returns the open session or creates a new one (30 minutes to 24 hours, never past `balanceDueAt`), key `idempotencyKeyFor("balance", bookingId, attempt)`. Seller can complete only after `startAt`.
- **AC2:** `payoutEligibleAt` = balance paid + `serviceReleaseDays` (R16), or the R7 delay if longer. **This is the only wait.** The spec reads as if release and payout delay stack. The deposit and the balance are separate transfers, each from its own charge.
- **AC3:** at `balanceDueAt`, retrieve and close the session first, then UNPAID_BALANCE. The seller keeps the deposit less its share of the fee. The booking goes to the admin queue. Payout wait starts then.
- **AC4 (R15):** cutoff from the snapshot, measured to `startAt`. Exactly 48 hours is free. Commission on a kept deposit stands; on a refunded one it reverses. A free cancellation costs the seller the processing fee under R8 (Q6). No-show can be marked only after `startAt`.
- **AC5:** rescheduling isn't in the approved rules (Q4). It re-checks the slot, service area and constraint.
- **AC6:** the existing messages API starts 1:1 chats, and reuses any two-person conversation. A booking thread needs its own `conversationId` and its own participant rule. Reuse the tables, the message list and the send route after checking its access rule.
- **AC7:** the sweep ignores `market.enabled` and uses the M3d payout code.

**Tests:** each path settles to zero in the ledger: complete and paid, unpaid balance, cancel at 48 hours and at 47:59, no-show, seller cancel, refund after release across both charges; session paid at the deadline; market off mid-booking.

## 3. Build order

Finish M2d first. Then: **M3a-1, M3a-2, M3b, M3c, M3d-1, M3d-2, M4a, M4b, M4c.**

**None can run in parallel in one working tree.** Every sprint edits `scripts/audit-v62-routes.mjs`, and most edit `schema.prisma`, `admin-titles.ts`, the seller pages or the gateway. The nearest candidate is M4a's pure `generateSlots` with its test. It touches no shared file and could be written during M3c or M3d.

| Sprint | fno-sprint | fno-test |
|---|---|---|
| M3a-1, M3a-2, M3b, M3d-1, M3d-2, M4b, M4c | Opus | Opus |
| M3c | Sonnet | Opus (new access options) |
| M4a | Opus | Sonnet |

Before M3b can be checked for real: the webhook endpoint needs `charge.updated` and `refund.failed` added to the O1 list, created with API version `2025-02-24.acacia`. "Pull status from Stripe" covers Preview until then.

New routes, for `marketRoutes`, include `/api/admin/market/rules` and those in the original spec. e2e runs stay scoped to `market-*`. Teardown can't delete ledger, acceptance or order rows.

## 4. Stripe facts

**Checked in current docs, 2026-12-24**
- [S1] Session `expires_at` is 30 minutes to 24 hours; 100 line items; one discount. ([Create a session](https://docs.stripe.com/api/checkout/sessions/create))
- [S2] Asynchronous capture is the default; `balance_transaction` may be null; `charge.updated` follows within 1 hour. ([Asynchronous capture](https://docs.stripe.com/payments/payment-intents/asynchronous-capture))
- [S3] Transfers on one `source_transaction` can't add up to more than the charge. Refunds don't touch transfers. A reversal needs available balance or connected reserves. ([Separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers))
- [S4] A reversal's balance transaction type is `transfer_refund`. ([Balance transaction types](https://docs.stripe.com/reports/balance-transaction-types))
- [S5] Idempotency keys can be removed after 24 hours. ([Idempotent requests](https://docs.stripe.com/api/idempotent_requests))
- [S6] Webhook payloads use the endpoint's API version. ([Webhook versioning](https://docs.stripe.com/webhooks/versioning))
- [S7] `shipping_details` moved to `collected_information` in 2025-03-31. ([Changelog](https://docs.stripe.com/changelog/basil/2025-03-31/checkout-session-remove-shipping-details))
- [S8] Processing fees aren't returned on refunds. Refunds can be pending or fail. ([Refunds](https://docs.stripe.com/refunds))
- [S9] `btree_gist` on Neon. ([Neon extensions](https://neon.com/docs/extensions/pg-extensions))
- Only an `open` session can be expired. ([Expire a session](https://docs.stripe.com/api/checkout/sessions/expire))

**Not verified: confirm with a test-mode payment**
- That a `transfer_refund` transaction's `source` is the reversal id (`trr_`). Reconciliation depends on it.
- How Stripe splits a coupon across lines, including shipping lines, and that our line id comes back through `price.product.metadata`.
- That capture is asynchronous for Checkout on API version `2025-02-24.acacia`. The code must handle both.
- Which address Stripe Tax uses for a service, and how a deposit is taxed. The second is also a question for a tax professional.
- The card minimum charge ($0.50 assumed).

## 5. Owner decisions

The default is what gets built if the sprint starts without an answer. "None" means that part waits.

| # | Question | Default | Affects |
|---|---|---|---|
| Q1 | How are affiliates paid their marketplace commission: marked paid by hand, as today, or by Stripe transfer? | None. Commission accrues and reverses but can't be paid | M3d-2 |
| Q2 | Can a service take a 0% deposit? If so, is it confirmed with no payment? | None. 0% listings can't be booked | M4b |
| Q3 | If the buyer confirms a service early, is the seller paid sooner? | No. It is recorded; the 7 days still run | M4c |
| Q4 | Rescheduling: once, up to the 48-hour cutoff, by either side? | None. This was never approved | M4c |
| Q5 | Can a suspended seller ship orders already paid, and are they paid? | They can ship. Payouts wait until reactivated | M3c, M3d |
| Q6 | When a buyer cancels a booking for free, does the seller really carry the card fee? R8 says so. | Follow R8, with the waiver available | M4c |
| Q7 | Does a promo code also reduce shipping? FNO pays for it if so. | Yes, as Stripe applies it | M3a |
| Q8 | Do promo codes work on bookings, and on the deposit, the balance or both? | No codes on bookings | M4b |
| Q9 | Can a seller buy from their own shop? | Allowed, with no commission. Refusing it is safer for reviews later | M3a |
| Q10 | Does "90 days old" (R7) run from activation or from account creation? | Activation | M3a, M3c |
| Q11 | Can a buyer cancel a goods order before it ships? | No button. They ask the seller, who can cancel | M3d |

Not legal or tax advice. Nothing here has been reviewed by counsel (D12).
