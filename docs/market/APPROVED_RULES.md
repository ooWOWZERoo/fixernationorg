# Fixer Market: approved business rules

**Approved by the owner on 2026-12-24** with the instruction "approve business rules to match what Amazon and Etsy do". This file replaces the "proposed defaults" table in `BUILD_SPEC.md` section 4 (O2 and O3). Every value below is stored as configuration (a terms row or a `Setting`), never as a constant in code, so the owner can change it without a release.

Where Amazon and Etsy publish a rule, we follow it. Where they don't (services), the earlier default stays and is marked. Facts about Amazon and Etsy come from public help pages and seller blogs found on 2026-12-24. They are marketplace practice, not legal advice, and not counsel reviewed (D12).

## Approved rules

| # | Rule | Value | Matches |
|---|---|---|---|
| R1 | Take rate base | 15% of list price times quantity, shipping excluded (decision D3 stands) | Differs on purpose: both Amazon and Etsy also charge on shipping. Owner can revisit (backlog B4). |
| R2 | Shipping | Each seller sets flat-rate shipping profiles, with an optional free-over amount | Etsy shipping profiles |
| R3 | Proof of shipping | A goods order can only be marked shipped with a carrier and a tracking number | Amazon and Etsy both require tracking |
| R4 | Delivery confirmed | Buyer taps "received", or automatically 14 days after the ship date. Setting: `autoDeliveryDays` | Both pay out on delivery; we have no carrier-tracking feed yet (backlog B2) |
| R5 | Payout eligibility | 7 days after delivery. Setting: `payoutDelayDays` | Amazon "delivery date + 7" |
| R6 | Payout schedule | Weekly sweep, every Monday. Setting: `payoutCadence` | Etsy default (weekly, Mondays); Amazon is every two weeks |
| R7 | New sellers | Tier NEW sellers wait 14 days after delivery instead of 7, until the seller is 90 days old or promoted. Settings: `newSellerDelayDays`, `newSellerPeriodDays` | Etsy: new sellers' funds are available 14 to 20 days after a sale. Whether to also hold back a percentage is an M5 decision. |
| R8 | Refunds | Our take fee and any commission come back in proportion to the refund. The card processing fee does not come back, so the seller carries it. Tax is returned in full. A Super Admin can waive the processing share for one order, with a reason | Stripe never returns processing fees. Amazon and Etsy keep card fees out of refunds for the seller (not confirmed on a primary page for Etsy). **This replaces the earlier default where FNO absorbed the fee.** |
| R9 | Seller owes money | Netted against the next payout and visible to admin. If no payout is due, it shows as a balance owed | Both marketplaces recover from future earnings |
| R10 | Stock reservation | 30 minutes at checkout | Stripe's minimum session life |
| R11 | Commission | Paid from FNO's take, percentage rules only, capped at the line fee; no commission to a seller, their team, a shared payout account, or the buyer themselves; the buyer keeps the discount | Owner rules (D4, no-self-commission) |
| R12 | Member discounts | FNO funds them unless the seller opts in | D4 |
| R13 | Super Admin only | Flags, terms, document publishing, refunds, payout holds | Governing rules |
| R14 | Service capacity | One booking at a time per seller | **No Amazon or Etsy equivalent.** Default kept. |
| R15 | Service cancellation | Free up to 48 hours before the start. Later cancels and no-shows forfeit the deposit. If the seller cancels, the buyer gets everything back | **No Amazon or Etsy equivalent.** Default kept. |
| R16 | Service balance | A second payment link at completion, valid 7 days. If unpaid, the seller gets the deposit only and the order lands in an admin queue. Auto-release 7 days after the balance is paid | Follows R5 |

## Provisional rules for M5 (trust)

These follow Amazon and Etsy and are the starting values for the M5 spec. Revisit before M5 is built.

| Rule | Value | Matches |
|---|---|---|
| Buyer protection window | 90 days from the estimated delivery date | Amazon A-to-z (secondary sources) |
| Seller response time | 48 hours to answer a buyer's help request or a case | Etsy |
| Who pays for a lost dispute | The seller. The amount is taken from their balance or next payout. FNO carries fraud losses it chooses to cover | Etsy recoups from the seller's account |
| Seller performance target | Order defect rate under 1% | Amazon (official) |
| Return policy | Each seller states their own return terms on the listing; FNO protection covers "not received" and "not as described" | Etsy shop policies |

## Buyer cases: what the hourly job may do

**Owner confirmed on 2026-12-25.** The hourly case job may complete a refund that a Super Admin has already approved, when that refund was saved but cut off before Stripe answered. It looks for the refund in Stripe first and only sends it when it isn't there, so the buyer can't be refunded twice. It never decides a case. An approval whose refund wasn't saved yet waits for a Super Admin.

## Backlog (decided to defer)

| # | Item | Note |
|---|---|---|
| B1 | **Tax-exempt status** | The owner confirms FNO is **not** tax exempt today. Treat FNO as an ordinary taxable business. The question stays in the backlog and does not block anything. Stripe Tax setup still needs a head-office address. |
| B2 | Carrier-tracking integration | Delivery confirmed from carrier events instead of a 14-day timer |
| B3 | Refund administration fee | Amazon keeps a small fee on some refunds. Not confirmed, not adopted. |
| B4 | Take fee on shipping | Amazon and Etsy charge on shipping; D3 does not |
| B5 | INFORM Consumers Act | May apply once a seller passes 200 sales and $5,000 in 12 months. M5 adds a warning only. |
| B6 | Counsel review (D12) | Owner chose not to engage counsel. Risk logged. |
| B7 | Amazon late-shipment and cancellation thresholds | Could not be confirmed. Scorecard targets set at M5. |
| B10 | Automatic commission payouts to affiliates | Affiliates are paid by hand (Q1). A Super Admin marks the commission as paid with a payment reference. Paying them through Stripe Connect isn't built. |

## Owner decisions needed

Found while testing M3d-1. Nothing here is built. Each row says what happens until the owner decides.

| # | Item | Today |
|---|---|---|
| B8 | **Assigning a Stripe Dashboard refund to a seller** (today it only flags and holds the order) | Every seller on the order is held for review. Releasing the review hold pays the seller in full, so the refund is FNO's cost. The Super Admin has to tick a box saying so. |
| B9 | **Orders still waiting for Stripe's card fee on payout day** | They are skipped and wait for the next weekly payout. The Payouts page shows how many there are, and a Super Admin can use "Run now" once the fee is in. |
| B11 | **Settling the negative row after a paid commission is refunded** | "Pay all" pays the net amount and closes the negative rows in the same transaction (SP-M3d-2, from the M3d-1 test review; owner confirmed 2026-12-26 (all defaults approved)). Marking one commission as paid by itself pays it in full and leaves the negative row open for the next "Pay all". |
| B12 | **Closing the review when the buyer was paid back outside our refund form, or a refund bounced** (from the second M3d-1 test review) | **Canceled part, refund failed:** the review can't be finished until the refund goes through from the order page. If somebody refunded it in the Stripe Dashboard instead, or the bank paid the buyer after a dispute, we can't record that, so the order stays in the review queue (B8). **Refund that bounced after Stripe took it:** our ledger still says refunded and it can't be sent again from the order page, so a Super Admin can finish that review with a note even if the buyer hasn't been paid. The owner decides how these are recorded, and whether a bounced refund should block "Finish review" as well. |
| B13 | **Paying commission on simulated sales and test sellers' sales** (from the M3d-2 test review) | "Pay all" leaves these out by default, along with their refund rows. They aren't in the queue total or the "owed" figures, and the Commissions page lists them separately as "Simulated, not payable". A Super Admin can still mark one as paid by itself from the affiliate's page. The owner may want a separate way to pay test sellers' affiliates. |
| B14 | **Paying an affiliate who is suspended** (from the M3d-2 test review) | "Pay all" pays a suspended affiliate's ordinary commission and settles their marketplace refund rows. If they also have marketplace commission waiting, it is refused and nothing is paid until they are active again. The owner decides if a suspended affiliate should be paid at all, and if both kinds should follow the same rule. |
| B15 | **Licenses for a listing in more than one state** (from the M5f test review) | A category that needs a license needs a current one for **every** state in the listing's service area. A live listing can't add a place in a state the seller has no license for. A place whose state we can't read counts as not covered. Insurance has no state rule. A subcategory needs its own credentials and the ones its parent category needs. The owner may prefer another rule, such as letting the listing go live and only taking bookings in the licensed states. **Also to confirm:** a seller can have one request waiting for each kind **and state**. The spec says one for each kind, but a seller in several states has to send several. |
| B16 | **A booking the seller never marks as done or missed** (from the M4c test review; owner confirmed 2026-12-26 (all defaults approved)) | Nothing moves by itself: the booking stays booked, the buyer isn't asked for the balance and the seller isn't paid. Admins get one notice on the site 3 days after the start, and the booking is listed under "Bookings with no outcome" on the Marketplace orders page until the seller says how it went. Setting: `market.rules.bookingOverdueDays`, 3 until a Super Admin saves another number. It changes no money. The owner confirms the 3 days, and decides whether such a booking should ever close by itself. |
| B17 | **Booking reminders** | Owner confirmed 2026-12-25 (yes to reminders); hours value owner confirmed 2026-12-26 (all defaults approved). The buyer and the seller's owner and managers each get one reminder, on the site and by email, about 24 hours before a paid booking starts. Setting: `market.rules.bookingReminderHours`, 24 until a Super Admin saves another number (1 to 168). At 9:00 in the seller's time zone on the day after the booking ended, the seller's owner and managers are asked once whether it happened, if it has no outcome yet. The admin notice in B16 stays as the safety net. The hourly `market-cases` job sends both, and an admin can use "Run now" on the Marketplace page. They change no booking and no money, so they stop while `market.enabled` or `market.bookingEnabled` is off. The visit's address is never in them. |
| B18 | **Protection against requests from other sites (CSRF)** (from the final security audit) | No page or API route on the whole site checks where a request came from. Nothing was built. The sign-in cookie's own settings are the only protection. The owner decides if we add a check. |
| B19 | **The secret for scheduled jobs in the web address** (from the final security audit) | `/api/cron` still accepts `?token=` as well as the Authorization header. Vercel sends the header. The cPanel jobs that aren't in `vercel.json` use the address form, as `docs/SECURITY.md`, `docs/HOSTING_VALIDATION.md` and our own browser tests do, so taking it out would stop them. A secret in an address can end up in server logs. To close this, move those jobs to the header first. |
| B20 | **The buyer's email in the audit log** (from the final security audit) | Every audit entry keeps the email of whoever did it, buyers included. The owner decides if buyers should be kept by id only, and for how long. |
| B21 | **How long shop staff can see a buyer's address** (from the final security audit) | Nothing hides it after delivery. The owner decides if it should go away, and when. |
| B22 | **Limits that are fixed in the code** (from the final security audit) | Prices from $1 to $10,000. 200 listings a shop. 3 open checkouts a person. 20 lines in a cart. 5 cases, 10 reviews and 10 reports a person a day. Invitations last 14 days. Scorecards look at 90 days. Low stock starts at 5. None is a Setting, so changing one takes a release. The owner confirms the numbers, or says which should be Settings. |
| B23 | **Who can change a seller's tier** (owner confirmed 2026-12-26 (all defaults approved)) | Only a Super Admin who isn't part of the shop, and it's in the audit log. The tier changes how long the seller waits to be paid and whether we keep a reserve. Any admin can still choose the tier when they create or invite a seller. |
| B24 | **What an admin can still do for their own shop** (owner confirmed 2026-12-26 (all defaults approved)) | The rule below covers money, terms, the tier and listing decisions. An admin can still activate, suspend or reinstate a shop they're part of, edit its profile, and take themselves off its team. All of it is in the audit log. |
| B25 | **Refunds after a dispute that was lost for only part of the order** (from the final money audit) | A lost dispute stops every later refund on the order, including a seller's cancellation (see "Bank disputes" below). The reason given there, that the bank has already paid the buyer, is wrong when the dispute was for only part of the payment. Example: a 12,000 order from two sellers, and a 6,000 loss against seller A. Seller B can no longer cancel, and an admin can't refund anything. Recommendation: allow refunds up to what the bank did not take, counted per seller. The owner decides. Nothing was changed. |
| B26 | **A bounced refund during the 14-day clean period (OD23)** (from the final money audit; owner confirmed 2026-12-26 (all defaults approved)) | A refund the bank sends back shows as a difference between our ledger and Stripe until it is sent again. A bounce during the 14 days therefore breaks the streak, and the count starts over. The owner confirms that this is intended. |
| B27 | **Paying a shop that has closed** (gap fix, 2026-12-26; owner confirmed 2026-12-27, all defaults approved) | A shop that closed while it wasn't suspended is still paid for orders that were already paid and are delivered or done, once the normal wait is over and no hold is open. It can't take new orders. The Payouts page marks it "Closed, final payouts only". A suspended shop isn't paid, and neither is one that was suspended when it closed. Closing is final, so that money has no way out until the owner decides. |
| B28 | **The longest a payout hold may last** (gap fix, 2026-12-26; owner confirmed 2026-12-27, all defaults approved) | There is no maximum and nothing is released by itself. A Super Admin can set `market.rules.holdReviewDays` ("Old payout holds" on the Marketplace page). Holds older than that get their own list on the Payouts page. It has no fallback: while it's empty there is no list. The owner picks the number, and says if a hold should ever end by itself. |
| B29 | **Return terms on each listing** (gap fix, 2026-12-26; owner confirmed 2026-12-27, all defaults approved) | The seller fills them in for every item before it can be sent for review, digital items included. They're saved with the order line, and a case uses them even when our own return policy isn't set. A listing without them keeps our default. "No returns" stops a change-of-mind return and nothing else. Changing them doesn't send a live listing back for review. A restocking fee can be up to 50% (the Policy page's limit) and is only shown to the admin who decides the case. |
| B30 | **How long order records and personal details are kept** (gap fix, 2026-12-26; default approved 2026-12-27, which is no period; a number is still open) | No period is set anywhere. `/privacy` says they are kept as long as tax, accounting and other laws require, with no number. See decisions 67, 68 and 74 in `OWNER_DECISIONS.md`. |
| B31 | **Rehearsal on production** (SP-M6a, 2026-12-29; built, owner to confirm) | While checkout is off, a Super Admin can let up to 5 buyers check out with up to 5 sellers. The buyer is matched by the verified email on their account, and every item has to come from a listed seller. Production also needs the unlock, the marketplace on, live Stripe and automatic tax. It signs nothing. Browsing isn't restricted. The audit log keeps every change, every refused try and every order made this way, with ids in place of emails. See decisions 93 to 95 in `OWNER_DECISIONS.md`. |

## M5 build assumptions (2026-12-25)

The owner authorized M5 on 2026-12-25 ("Build M5 too") without answering the 24 open decisions in `BUILD_SPEC_M5.md` section 0. So each one was settled by this rule, and no approved rule above was changed:

1. The approved rules win. The "Provisional rules for M5" and R1 to R16 above beat the spec's suggestions. That is why the buyer protection window is 90 days from the estimated delivery date (the spec said 30 days from delivery), the seller response time is 48 hours (the spec said 3 business days), and a lost dispute is paid by the seller.
2. For every other decision, the spec's recommended default is used as a **build assumption**. It is not an approved rule.
3. No value is switched on by this table. Each policy value starts unset in the database, and the feature that needs it stays off until a Super Admin sets it (see below). Code never falls back to a value written here.

Every row is **owner confirmed 2026-12-26 (all defaults approved)**.

| ID | Decision | Value used | Basis | Stored in | Used by |
|---|---|---|---|---|---|
| OD1 | New-seller reserve | 10% of the seller's net earnings, sellers on the New tier only | Spec default | `reserves.newSellerBps` (1000) | M5a |
| OD2 | How long a reserve is held | 90 days after the order becomes eligible for payout | Spec default | `reserves.releaseDays` | M5a |
| OD3 | New-seller hold | 7 extra days on the payout date for New-tier sellers, which gives the 14 days in R7 | Spec default, consistent with R7 | `holds.newSellerDays` | M5a |
| OD4 | When a seller stops being New | An admin decides. No automatic promotion. R7's 90-day end of the longer payout wait is untouched | Spec default | `Seller.tier` (code) | none |
| OD5 | Returns | 30-day window from delivery. The seller pays return shipping when the item is wrong or faulty, the buyer pays for a change of mind. No restocking fee. Each seller also states their own terms on the listing | Spec default, plus the provisional rule on return policy | `returns.windowDays`, `returns.shippingPayer`, `returns.restockingFeeBps` | M5b |
| OD6 | Buyer protection | Covers "not received" and "not as described" (and a service not done, or done very differently). Window is 90 days from the estimated delivery date, or the service date for a booking. A claim pays at most what the buyer paid for that item or service | Provisional rule (90 days, not 30) | `protection.windowDays`, `protection.claimCap` | M5b |
| OD7 | Who pays when the seller's money can't cover a protection refund | The seller first (reserve, then next payouts), then Fixer Nation covers the rest | Provisional rule and spec default | `protection.shortfallPayer` | M5c |
| OD8 | Seller response time on a case | 48 hours, then the case goes to an admin. No automatic refund | Provisional rule (48 hours, not 3 business days) | `cases.sellerResponseHours` | M5b |
| OD9 | Who decides a case | An admin recommends. A Super Admin approves anything that moves money | Spec default, matches R13 | code | M5c |
| OD10 | Who bears a lost chargeback | The seller bears the disputed amount, taken from their balance or next payout. Fixer Nation bears fraud-reason losses and all Stripe dispute fees | Provisional rule and spec default | `disputes.lossBearer` | M5d |
| OD11 | When to take back money already sent | Hold unsent money at once. Reverse sent money only after a loss or when we accept the dispute | Spec default | `disputes.reversalTiming` | M5d |
| OD12 | Internal deadline for dispute evidence | The seller has 72 hours. Fixer Nation submits at least 48 hours before Stripe's due date | Spec default | `disputes.sellerEvidenceHours`, `disputes.submitBufferHours` | M5d |
| OD13 | Who can review, and until when | The buyer of that item or service, once it is delivered or completed, for 90 days. A refund doesn't remove the right to review | Spec default | `reviews.windowDays` | M5e |
| OD14 | Are reviews checked before they appear | Yes, for the pilot. The same checks for every star rating | Spec default | `reviews.premoderate` | M5e |
| OD15 | Editing and replying | One edit within 14 days, checked again. One seller reply, also checked | Spec default | `reviews.editWindowDays`, `reviews.sellerReply` | M5e |
| OD16 | Reports that hide a listing | None. Three open reports raise a listing's priority. Only an admin hides it | Spec default | `reports.priorityThreshold` | M5f |
| OD17 | Who can report a listing | Any signed-in user, with a rate limit | Spec default | code | M5f |
| OD18 | Badges | License and Insurance only. An admin checks the issuer's own records, writes down what they looked at, and sets an expiry | Spec default | `badges.types`, `badges.expiryRule` | M5f |
| OD19 | Unlicensed or uninsured services | Allowed with no badge, except in categories the owner marks "license required" | Spec default | `MarketCategory.requiresCredential` (code and data) | M5f |
| OD20 | Scorecards | Order defect rate, late shipments, response time, seller cancellations and rating. Admin and the seller only. No automatic penalty. Nothing shown under 10 orders. Defect target is under 1% | Provisional rule (1% target), otherwise spec default | `scorecard.metrics`, `scorecard.minOrders`, `scorecard.defectTargetBps` | M5g |
| OD21 | Auto-cancel orders a seller never ships | Off. An overdue order goes to an admin queue | Spec default | `sla.autoCancel` | M5g |
| OD22 | Public link to /market in the site header | Off until the owner turns it on, after the launch gate is signed | Spec default | The `market.headerLink` switch on the Marketplace page, not the policy store | M5h |
| OD23 | Test period for the zero-variance check | 14 consecutive daily runs, including a refund, a lost dispute and a booking | Spec default | `launch.reconcileDays` | M5h |
| OD24 | Policy wording | The owner writes or approves it. It ships labelled "DRAFT, not counsel reviewed" | Spec default | `MarketDocument` (not the policy store) | Launch gate item 4 |

Three things in this table lean on the owner's earlier words and are worth a second look:

- The provisional rule says "each seller states their own return terms on the listing". OD5's 30-day window is kept as the platform default for when the seller's terms say nothing. If the owner wants no platform default, leave `returns.windowDays` unset.
- The provisional rule says Fixer Nation carries fraud losses "it chooses to cover". OD10's default makes that automatic. If the owner wants it decided case by case, say so before M5d is built.
- OD1 to OD3 are also fields on the commercial terms rows (`reserveBps`, `reserveReleaseDays`, `holdDaysNewSeller`). Settled in SP-M5a-2, see "Reserves and the new-seller wait" below.

### Reserves and the new-seller wait: which value counts (SP-M5a-2)

Three values exist twice: on the commercial terms and in the policy store. This is how the code uses them (`reserve-core.ts`, `inForce`). **owner confirmed 2026-12-26 (all defaults approved).**

1. **The terms decide whether.** Each order line's saved terms must name the value (`reserveBps` and `reserveReleaseDays` for a reserve, `holdDaysNewSeller` for the extra wait). Missing or null means no reserve and no extra wait. A zero in the terms also means none, whatever the policy says.
2. **The policy decides how much.** The matching `market.policy.*` value must be set too. While it isn't, the feature is off. The recommended value is never used in its place. When both are set and differ, the policy's number is used. That includes orders sold before the policy was changed and not yet paid out.
3. The amounts are fixed once: the reserve and its release date at the first payout, the wait when delivery is recorded. Later changes don't move them.

Smaller choices made while building it, also for the owner confirmed 2026-12-26 (all defaults approved):

- **Only sellers on the New tier when the first payout runs** have a reserve kept back (OD1). Someone promoted before that has none.
- **The extra wait counts towards R7's 14 days.** The wait is the longer of "ordinary wait plus the extra days" and R7's 14. With the recommended 7 days that is 14, not 21. Like R7, it ends after 90 days or on promotion.
- **Shipping isn't in the reserve.** The rate applies to each line's net after our fee, the card fee and refunds, rounded down per line, as the spec says.
- **The reserve is kept back before older debts are netted (R9)**, so a debt comes out of what's left.
- **A reserve only covers its own order.** It isn't used for debts on the seller's other orders.
- **A due reserve waits** while the order has any payout hold or an unfinished refund. Reserves are released by the daily run, and the money goes out with the next weekly payout.
- **Saved terms that can't be read** only matter once both reserve policy values are set. While either is unset, no reserve is kept and the terms aren't read. Once both are set, the payout for that order stops with an error instead of going out without a reserve. This shouldn't come up: the column can't be empty, and an order whose terms can't be read is refused when its payment is recorded.
- **A transfer planned just before a pause** stays open. The next run asks Stripe whether it went out. If Stripe doesn't have it, it's sent once payouts are running again. If they're still paused and it's more than 10 minutes old, it's marked as not sent, and the money is paid after the pause.
- **While payouts are paused**, debts aren't netted either, because that is part of a payout. The missed payout day is caught up by the first daily run after the pause.

### Buyer cases: choices made while building (SP-M5b)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**.

- **With the marketplace switched off, cases are off too.** Their pages can't be opened and the hourly job doesn't move them on. Payout holds that cases already placed stay in force. The M5 spec asked for open cases to keep working while the switch is off. The build brief said the opposite, and the brief was followed.
- **Estimated delivery date** is the payment date, plus the seller's handling days, plus the automatic-delivery days. The 90 days of buyer protection run from that date even when the item arrives later.
- **"Not received" can be reported** from the estimated delivery date, or from the day the order is marked delivered if that's earlier. A service counts from when it was marked complete, or from its booked end time.
- **A seller's answer is an offer.** Agreeing to a refund moves no money. An admin acts on it (SP-M5c).
- **A seller can answer once.** A late answer still counts until the case has gone to an admin.
- **A buyer can ask us to step in** once the seller has answered or their time is up. There is no time limit yet for sending an item back.
- **A buyer can withdraw a case** unless the item is already on its way back. The payout hold stays until an admin releases it, and admins are told. A new case on the same item is allowed while there's still time.
- **While a bank dispute is open on the order**, a buyer can't open a case on it.
- **Amounts are before tax.** A claim can ask for no more than is left of what the buyer paid for that item. If `protection.claimCap` is `order_amount_paid`, a protection claim can ask for up to what's left of that seller's part of the order (their items plus their shipping, less refunds already made). It never reaches another seller's items. A return stops at the item. A seller's offer has the same limit, worked out again when they answer.
- **Admins are told** when a case goes to them, a seller agrees to a refund or offers part of one, a returned item is back, or a buyer withdraws. If a returned item is still waiting after as many hours as the seller had to answer, admins get one reminder. There is no policy value for how fast an admin should decide.
- **Five cases a day** counts the cases a buyer really opened in the last 24 hours, withdrawn ones included.
- **Dates in refusals are in UTC and say so**, because we don't know the buyer's time zone there.
- **Only the shop's owner gets the notices**, and at most one email an hour per case about messages, to keep mail volume down.

### Deciding buyer cases: choices made while building (SP-M5c)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**. Admins can decide cases with the marketplace switched off.

- **Any admin recommends, and a Super Admin approves everything**, including "no refund" and "replace it". OD9 only asks for a Super Admin when there's an amount, but every decision lifts a payout hold, and R13 keeps those for Super Admins. The same Super Admin may recommend and approve. An admin who owns the shop, works for it, or is the buyer can do neither.
- **Only the newest recommendation can be approved.** One that failed at Stripe can't be tried again. The case stays open with the error on it, and a new recommendation is needed. An earlier refund that Stripe made after all is found first, so the buyer is never paid twice.
- **A booking paid as a deposit and a balance can need two refunds for one decision.** The case settles only when both have gone through and add up to what was approved. If one fails, the case and its payout hold stay as they are, admins see how much is missing, and a Super Admin sends only that part again under the same approval. The hourly job never sends it by itself.
- **"The seller's next payouts"** (OD7) means money we already hold for the seller on other orders, with no hold on it, that isn't being sent and isn't needed for their older debts. That part stays a debt and comes out of their next payout. Fixer Nation covers what's left right away, instead of waiting for sales that may never come.
- **The three settings of `protection.shortfallPayer`:** `seller_then_platform` works as above. With `seller_only`, everything stays a debt of the seller. With `platform`, Fixer Nation covers all that the seller's reserve, unsent money and sent money on this order can't. Until it's set, protection cases can't be refunded from the console.
- **The card fee is part of what the seller owes** (R8), so it can be part of a shortfall. A Super Admin can still choose to carry it, with a reason, and it's then a processing cost.
- **Fixer Nation never covers more than the Super Admin saw** when approving. If Stripe takes back less than expected, the rest stays a debt of the seller and admins are told.
- **A return** never uses Fixer Nation's money. What the seller can't cover stays their debt (R9). A restocking fee is only suggested in the form, and the admin decides.
- **A case reaches only the seller it's about.** With `order_amount_paid`, a claim can cover that seller's items and shipping, and nothing from another seller on the same order.
- **While a bank dispute is open**, no refund can be approved. A bank's inquiry is the exception since SP-M5d: the whole order can still be refunded in full, and nothing less.
- **"Replace it" lifts the payout hold right away.** Nothing checks yet that the replacement was sent.
- **A refund that bounces at the bank after the case is settled** puts the order under review, as any refund does. Since SP-M5d it also opens the case again, with its payout hold, and admins get a link to it.
- **The buyer and the seller see the outcome and the reason**, but not who decided. Emails say there's a decision and link to the case. They never quote the reason.

### Bank disputes: choices made while building (SP-M5d)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**. Disputes work with the marketplace switched off, because they're about orders that already happened.

- **The seller's share is what the buyer paid for their part, tax included**, capped at what's left after refunds and earlier lost disputes. Our platform fee isn't given back, so a seller can end up owing more than they earned on the order. Affiliate commission on the lost amount is taken back, as for a refund. The sales tax we owe doesn't change (S9).
- **Fraud losses are ours automatically** when the bank's reason is `fraudulent` and the policy is the recommended one. No other reason counts as fraud.
- **An order with several sellers** waits for a Super Admin to divide the amount. Until then every seller on it has a payout hold, and a loss isn't booked.
- **Each policy is copied when the dispute opens.** One that wasn't set then is filled in once, with the first value it's given. A lost dispute with no policy waits, with its hold, and shows up as "Needs a look".
- **After a lost dispute the order can't be refunded at all**, not even for a different item, because the bank has already paid the buyer. While an inquiry is open, only a full refund of the whole order works.
- **A canceled order that is then lost to a dispute** (its refund was stopped by the dispute) keeps no earnings for the seller and no fee for us (final money audit). When we carry the loss the seller ends at zero. When the seller carries it they owe only what a normal cancellation would leave: the card fee, plus the sales tax the bank took. A loss for part of the amount gives back that part. The rest stays on the order as money the buyer still has to get back, and it can't be refunded until B25 is decided. A win after the loss undoes it. Everything is in its own ledger entries.
- **`at_open`** takes back only what isn't with us anyway. The loss is still booked only once it's final, and a win sends the money out again.
- **A dispute won after we had lost it** gets a second journal that undoes the loss. The commission goes back to "pending". When the affiliate's side was paid or changed in between, nothing is moved and an admin is told.
- **A Super Admin submits, accepts, divides and syncs.** Any admin can write the evidence draft. An admin who bought the order or is on the seller's team can do none of it. A Super Admin who isn't part of the order can still lift a dispute's payout hold by hand on the order page.
- **Evidence needs both OD12 numbers.** Accepting a loss needs OD10 and OD11.
- **Sellers with the Staff role can read a dispute but not answer it.** The buyer's name isn't shown to them on it.
- **A fraud warning is closed by a Super Admin with a note**, which lifts its hold. Refunding is a separate step on the order page.
- **Taking over the card fee when a bounced refund is sent again** (final money audit) gives the seller only what buyer protection hadn't covered. The covered part moves from protection costs to card fees. On a refunded or canceled order it's refused when the seller has already paid the fee out of another payout.
- **A case that opened again after a bounced refund follows the SP-M5c rules for one that bounced earlier.** An admin recommends sending the same amount again and a Super Admin approves it. If only one of a booking's two refunds bounced, a Super Admin sends just that part under the first approval. Our totals count the money once, and what Fixer Nation covers never goes over what was approved. A Super Admin can also close the case as refunded by hand.

### Verified-purchase reviews: choices made while building (SP-M5e)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**. Reviews stay off, and nobody is asked for one, until a Super Admin sets `reviews.windowDays`, `reviews.premoderate` and `reviews.editWindowDays` under Policy. Replies to reviews have their own switch, `reviews.sellerReply`. No recommended value is ever used in place of one that isn't set. The marketplace switch must be on too.

- **Who can review (OD13).** The buyer of one order line, once it was delivered (a product) or its booking is completed (a service, so the balance is paid). A refund after that point changes nothing, and neither does a case or a bank dispute. A line that was refunded or canceled before anything was delivered has nothing to review. One review per line, which the database enforces.
- **"Verified purchase" is never a field.** The server works it out from the order line. Every review is one.
- **Nobody on the shop's team can review its work** (owner, manager or staff), even if they bought it before they joined. Each try is recorded as `market.review.blocked_self`.
- **Checked before it shows (OD14).** With `reviews.premoderate` on, a new review or reply waits in the queue. With it off, it shows at once and is only looked at if a shop or an admin flags it. The recommended value is on, for the pilot.
- **Moderation can't see the rating.** A review can be turned down for six reasons only: personal information, abusive or obscene, discriminatory, clearly false or misleading, suspected fake, unrelated. There is no "negative" reason. The queue is oldest first, has no sort or filter, and doesn't show the stars. The admin page shows, for each star rating, how many reviews were decided and how many were turned down, so a skew shows. Those counts use where a review ended up, so a review that was turned down and then fixed and published counts as published. The audit log keeps the earlier turn-down.
- **Editing (OD15).** The writer can change a review once, within `reviews.editWindowDays` of posting. It goes back to the queue when reviews are checked first. A review that was turned down can be fixed once the same way. One that was taken down can't be changed. Zero days means no edits.
- **Replying (OD15).** One reply per review from the shop's owner or a manager, checked like a review. The shop can't change or delete it. A shop can also report a review for one of the same six reasons. That adds a report to the queue (`MarketReviewReport`, a table the spec didn't list). A shop can never hide or delete a review. Only an admin can, and not for their own shop or a review they wrote.
- **The review window uses the value in force when the buyer was asked.** The hourly job saves it with the request (`MarketReviewRequest`). A buyer who writes a review before the job has reached them gets the value that's set now. Spec section G14 says to snapshot when the window opens, so this is close to it, not exact.
- **The request.** The hourly `market-cases` job asks each buyer once per line, by a notice on the site and one email that links to `/account/market-reviews` and offers nothing. It goes to everyone who can review, whatever happened with the order afterwards. Someone who works for the shop isn't asked. If the buyer has reviewed by the time the email would go out, or the window has closed, the email is dropped.
- **The label** is the first name and the last initial, taken when the review is written. A name that looks like an email address gives "A buyer". It isn't updated when the person changes their name, and it stays if the account is deleted.
- **Deleting an account** sets the review's and the reply's author to nothing. The review, its label and the line it belongs to stay, so the line can't be reviewed twice. Nothing in the app deletes accounts today. A buyer who has any order can't be deleted at all, because orders keep their buyer.
- **Simulated orders.** A review from a simulated order shows publicly on the Preview site only, never anywhere else.
- **The public pages** show the average only with its count ("4.0 out of 5 from 3 reviews") and "No reviews yet" when there are none. Only published reviews count. Search engines get `aggregateRating` only when at least one is published. Individual reviews aren't put in the structured data.
- **Plain text only.** No links or web addresses of any kind, no tags, 10 to 2,000 characters. 10 reviews a person a day. The reasons we may turn a review down are listed on the review form in plain words. The owner approves that wording.

### Launch gate, drills and the nightly check: choices made while building (SP-M5h)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**. What to do in each situation is in [RUNBOOK.md](RUNBOOK.md).

- **On production, checkout, service bookings and the header link need all six sign-offs of that site.** The Marketplace switch itself doesn't. The variable `FNO_MARKET_PROD_UNLOCK` is still a separate lock. Turning something off never needs a sign-off.
- **An item can't be signed while something the system checks is red.** The spec only asked for the evidence to be shown.
- **Preview and production have separate databases**, so production can't see the drills or the test period. For item 2, and for each drill in items 1 and 5 that hasn't passed on production itself, the Super Admin types where the proof is. (Drills on production: decision 93, owner to confirm.) Preview sign-offs are practice.
- **Taking a sign-off back, or evidence that turns red later, switches nothing off.** The page says so. The owner decides whether it should.
- **A clean day (OD23)** is a finished check against real Stripe with nothing wrong, test sellers included. The latest check of a day decides, so a day that's fixed and checked again counts. The days are counted back from yesterday in UTC. The refund, the lost dispute and the booking have to fall inside them.
- **Every check is kept**, not one row a day as the spec said, so that failed tries stay visible. Checks from before this release were only in the audit log and aren't counted. The first nightly run may check those days again.
- **The nightly check has its own job** at 02:30 UTC. Scheduled jobs don't run on Preview, so there somebody presses "Run for a day".
- **Pilot sellers** are all sellers that are active and not marked as test sellers.
- **Only a Super Admin can record a drill result** (changed in SP-M6a, owner to confirm; it was any admin). Results can't be changed. A pass needs a paid order, and a pass on simulated Stripe doesn't count.
- **Policy values the gate asks for:** bank disputes, buyer protection and the number of clean days, always. The others only once something uses them: one of their values is set, the commercial terms name them, or a category needs them.
- **The policy value `launch.headerLink` is gone.** It would have been a second switch for the same link.

### Admins who are part of a sale, and what the audit log keeps (security fixes, 2026-12-25)

**One rule, in one place (`party.ts`).** An admin is part of a sale when they bought it, own a shop that sold it, or are on that shop's team. Then another admin has to act, Super Admins included. The server refuses these, and keeps each try in the audit log as `market.own_party.refused` with ids only:

- Refunding, sending a refund again, finishing one, and taking over a card fee.
- Placing or releasing a payout hold, and finishing a review.
- Marking an order as delivered, and paying one part of an order by hand.
- Approving, sending back, taking down or putting back a listing of their own shop.
- Changing their own shop's tier, or adding terms for it or one of its listings.
- Adding themselves to any shop's team.

Buyer cases, bank disputes, fraud warnings, reviews, reports and badge checks already followed this rule. "Sync from Stripe" skips disputes about the admin's own orders, and the daily run reads them. "Run now" on the Payouts page pays everybody who is due, so it includes the admin's own shop. With only one Super Admin, nobody can refund that person's own orders until there's a second one.

**What people type stays out of the audit log where it can.** Reasons for refunds, card fee waivers, cancellations, payout holds, dismissed or acted-on reports and cases closed by hand are kept on their own row, and the audit entry has the id. Some reasons have no row of their own: releasing a hold, finishing a review, handling a fraud warning, pausing payouts, marking an order as delivered, and suspending a seller. Reasons for listing decisions are kept as well, because the listing only has the latest. For all of these the audit log keeps the text, up to 500 characters, with emails, keys, phone numbers and street addresses blanked.

**The limit of that:** pattern masking cannot catch every address, so free text lives on the business row. Admins shouldn't type names or addresses into those reasons. Entries written before this change keep what they had.

### How the owner confirms M5 policies

Open **Marketplace, then Policy** (`/admin/market/policy`) as a Super Admin. Every value shows as "Not set", with the recommendation beside it, the approved rule it follows (if there is one), and the feature that stays off until it is set. To confirm a row, press "Use the recommended value" (or type your own) and then Save. "Fill the empty fields with the recommended values" fills the form in one go, but nothing is saved until you press Save. Each change is written to the audit log with the old and new value, and clearing a value switches its feature off again. Ordinary Admins can read the page but not change it. Until a value is saved, the code that needs it refuses to run and says which one is missing. It never uses the number in this table.

## Sources (checked 2026-12-24)

- [Etsy: How to Receive Your Etsy Payments Deposit](https://help.etsy.com/hc/articles/360046998234)
- [Etsy: Why Hasn't My Money Been Deposited Yet?](https://help.etsy.com/hc/articles/360002080688)
- [Etsy: What is a Payment Account Reserve?](https://help.etsy.com/hc/articles/360058722214)
- [Etsy: How to Resolve a Case from a Buyer](https://help.etsy.com/hc/articles/360016126873)
- [Etsy Purchase Protection](https://help.etsy.com/hc/articles/7471925990807)
- [Amazon: Order defect rate](https://sellercentral.amazon.com/gp/help/external/G200285170)
- [Amazon: A-to-z Guarantee claims](https://sellercentral.amazon.com/gp/help/external/G27951)
- [Feedvisor: Amazon payments](https://feedvisor.com/university/getting-paid/) (third party, for "delivery date + 7")

## Build assumptions for M3 and M4 (set by the builder, pending owner review)

The M3/M4 spec review (`BUILD_SPEC_M3M4_AMENDMENTS.md`, section 5) raised eleven questions. The owner said to follow Amazon and Etsy practice and the existing system. Where that settles a question, the answer is below. The rest use the review's default. All are Settings or small code paths and can be changed.

| # | Question | Build assumption | Basis |
|---|---|---|---|
| Q1 | How affiliates are paid marketplace commission | Marked paid by hand in the existing Commissions page, as affiliate commissions are today. The mark posts a ledger entry. No Stripe transfer to affiliates yet. | Existing process |
| Q2 | 0% deposit on a service | Not allowed to book. A listing needs a deposit above 0%. Since SP-M4d it can't go live either, and the same goes for a deposit under $0.50 or a balance of $0.01 to $0.49. Live listings that already break this stay up and are listed on the Listing review page. | Review default |
| Q3 | Early service confirmation | Recorded only. The 7-day payout delay still runs. | Review default |
| Q4 | Rescheduling a booking | Not built. Cancel and rebook. | Never approved |
| Q5 | Suspended seller, orders already paid | They can still ship. Payouts wait until reactivated. | Review default |
| Q6 | Card fee on a free buyer cancellation of a booking | Follows R8 (seller carries it), with the Super Admin waiver. | R8 |
| Q7 | Promo codes and shipping | A code also reduces shipping, as Stripe applies it. FNO pays. | Review default |
| Q8 | Promo codes on bookings | Not allowed. | Review default |
| Q9 | A seller buying from their own shop | **Refused**: the owner, team members and anyone sharing the payout account cannot buy their own listings. | Amazon and Etsy both ban buying from yourself, and it keeps reviews honest |
| Q10 | When "90 days old" starts (R7) | From the day the seller became ACTIVE. | Review default |
| Q11 | Buyer cancelling a goods order before it ships | No button. The buyer messages the seller, who can cancel and refund. | Review default |

Needs the owner's explicit answer before the matching feature goes live: Q1 (confirm by-hand is acceptable), Q2, Q4.

### Seller scorecards and overdue orders: choices made while building (SP-M5g)

All of these are **owner confirmed 2026-12-26 (all defaults approved)**. Scorecards follow OD20 and the overdue queue follows OD21 above. A scorecard never changes a seller's tier, reserve, listings or status.

- **Off until set.** Scorecards need `scorecard.metrics`, `scorecard.minOrders` and `scorecard.defectTargetBps`. Canceling overdue orders needs `sla.autoCancel` switched on and `sla.cancelGraceHours`. The INFORM warning needs `inform.salesCount` and `inform.grossCents`. While any of a group is unset, that feature is off. The recommended numbers (10 orders, 1%, off, 48 hours, 200 sales, $5,000) are shown on the Policy page and never used.
- **The period.** The last 90 whole days before today on the seller's own calendar, worked out each night by the `market-scorecards` job (and by "Run now"). Orders are placed in a period by the day they were paid, cases by the day they were opened. Today isn't in it.
- **Order problems.** Lines on paid orders that went ahead (not canceled) are the base, a reading of "lines completed" that keeps a case on an order still in transit inside the base. A line counts if a buyer case ended with a refund or replacement, or a bank dispute on its part of the order was lost and wasn't for fraud. A dispute is about a part of an order, so it marks every line in that part. A line counts once.
- **Late shipments.** Shipped after the day paid plus the handling days, out of what shipped with a handling time. **Cancellations**: the seller's own cancel, a booking the seller canceled, and an order we canceled because it never shipped, out of all paid orders. **Response time**: the middle time to the seller's first message or answer on a case, from cases opened in the period. **Rating**: the average and number of the shop's reviews that are showing and were published in the period (the day an admin approved it, or the day it was written when reviews aren't checked first). Reviews of test orders follow the test order rule below. With no reviews there is no average.
- **Test orders.** Left out, unless every paid order in the period was a test order. Then they are counted and the card says so.
- **Under the minimum.** Below `scorecard.minOrders` the page is sent no metric numbers, for admins and sellers alike. It does say how many orders there are so far ("N of 10 orders so far"). OD20 says "nothing shown under 10 orders", and we read that as no metrics. **owner confirmed 2026-12-26 (all defaults approved) this reading**, or the count goes too.
- **The 12-month counter.** Admin pages only. Each paid, real, not canceled or refunded part of an order with a physical-goods line is one sale, and the gross is those lines' gross. The warning starts when both numbers reach 75% of both thresholds, because the law needs both. The text says to check whether it applies.
- **Overdue orders.** Paid goods orders past their handling time with no tracking number, listed oldest first. Each seller's part of a split order is its own line. When canceling is on, the seller is warned once (on the site and by email), and the order is canceled through the seller's own cancel path only if it still has no tracking number after the grace hours. Orders under review, on hold, with an open case or a refund already started are never canceled by the job. They are listed with the reason.
- **Overdue orders while the marketplace is off (owner confirmed 2026-12-26 (all defaults approved)).** Switching the marketplace off also stops the warnings and the cancellations, the same as it stops cases being sent to an admin. The overdue list still works, and scorecards are still worked out each night. Warnings already sent stay on record and their time keeps running. So when the marketplace is switched back on, an order whose warning has run out is canceled at the next nightly run, without a second warning, if it still has no tracking number and nothing blocks it. The owner may prefer that sellers are warned again.
