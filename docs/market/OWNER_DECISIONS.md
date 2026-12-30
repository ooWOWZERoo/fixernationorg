# Fixer Market: owner decisions checklist

Last updated 2026-12-26 (owner approved all defaults) on branch `feat/fixer-market`. Plain-words list of every open decision for the Fixer Market build, so you can approve by number. It pulls together `APPROVED_RULES.md` (rules R1 to R16, backlog B1 to B26, build assumptions Q1 to Q11, M5 assumptions OD1 to OD24), the three build specs, the `RUNBOOK.md`, and the setting names in the code. Nothing here is legal or tax advice, and none of it has been reviewed by counsel (decision D12).

## 1. How to answer

1. Reply with the numbers you approve. Example: "approve all defaults except 7 and 12".
2. For a number you don't approve, say what you want instead. Or write "explain 12" and you'll get a longer answer.
3. "Recommended" is what is built today. "If you say nothing" is what happens if you never answer.
4. Saying nothing never switches on real money. Checkout, bookings and the header link on the production site stay off until the six launch gate items are signed and the production lock is set (section 4).
5. Approving a number does not save a setting. Policy values start empty and a Super Admin saves them on `/admin/market/policy`. Section 4 lists them all.
6. "Build assumption" means nobody approved it. The builder picked it because no rule covered the case.

## 1a. Owner answer, 2026-12-26

**The owner approved every default on this list: all 89 decisions, as written under "Recommended".** Nothing is changed in the code by this answer. Three things still need action from the owner, because approving a default does not do the work:

1. **Policy values stay empty until a Super Admin saves them** on `/admin/market/policy` (decisions 4, 24, 25, 26, 33, 35 and 36, and the rest of the 29 keys in section 4). Features that depend on an unset value stay off.
2. **Decisions 75 to 79 need written text from the owner:** the seller agreement, buyer terms, buyer protection policy, the legal sections and the prohibited items list. The approved default is "the owner writes and publishes them". The drafts keep their "DRAFT, not counsel reviewed" label and are refused on production until then.
3. **Section 4 (setup steps in Stripe and Vercel) and the six launch gate sign-offs are still to do.** `FNO_MARKET_PROD_UNLOCK` is the last step and is not set.

## 1b. Owner answer, 2026-12-27

**The owner approved every default on the new decisions: 90, 91 and 92, and the open part of 74.** Nothing is changed in the code by this answer. What "default" means for each:

- **90:** a closed shop is paid for finished orders if it wasn't suspended when it closed. Money owed to a shop that was suspended when it closed stays with us. The approved default gives it no way out, so an owner decision is still needed if that should ever change.
- **91:** the approved default has no number. No list of old holds appears and holds stay until an admin releases them. A Super Admin can still save a number as "Old payout holds" at any time.
- **92:** return terms are required on every item, apply even when our own return policy isn't set, and a change doesn't need a new review. A restocking fee can be up to 50%, and an admin decides if it's taken.
- **74 (retention):** the approved default is that no keeping period is set. `/privacy` keeps its wording ("as long as tax, accounting and other laws require", no number). A number is still open (B30).

## 2. Already decided (not asked again)

- **D1 to D12, the scope.** Stripe Connect Express. Separate charges and transfers. Fixer Nation (FNO) is the marketplace facilitator. 15% take on list price. Sellers pay card fees. Goods and services. A curated pilot of 5 to 10 sellers. Sellers ship their own orders. A new `MarketOrder` model. US and USD only. Brand "Fixer Market" at `/market`. No counsel engaged, with the risk logged (B6).
- **Rules R1 to R16, approved 2026-12-24** ("match Amazon and Etsy where they publish a rule"). Take fee on list price times quantity, shipping excluded (R1). Flat-rate shipping profiles with an optional free-over amount (R2). Tracking number required to mark shipped (R3). Delivered when the buyer taps "received" or 14 days after shipping (R4). Payout 7 days after delivery (R5), weekly on Mondays (R6), 14 days for New sellers until they are 90 days old (R7). A refund returns our fee and any commission in proportion, tax in full, and the seller keeps the card fee cost, with a Super Admin waiver per order (R8). A seller who owes money is netted against the next payout (R9). 30-minute stock hold (R10). Commission comes out of FNO's take, percentage rules only (R11). FNO funds member discounts unless the seller opts in (R12). Flags, terms, documents, refunds and payout holds are Super Admin only (R13). One booking at a time per seller (R14). Free cancellation up to 48 hours before the start, a seller cancel refunds everything (R15). Service balance is a second payment valid 7 days, deposit-only payout if unpaid (R16).
- **No self-commission.** A seller, their team, a shared payout account or the buyer themselves never earns commission on that sale. The buyer keeps the discount.
- **A buyer who cancels on Stripe's page keeps their stock hold for about 31 minutes.** Accepted.
- **A subcategory with no tax code uses its parent's tax code.**
- **Promo codes respect their start date everywhere,** book sales included.
- **The hourly case job may finish a refund a Super Admin already approved,** after checking Stripe first so nobody is refunded twice. It never decides a case.
- **Yes to booking reminders:** one about 24 hours before a paid booking, and a morning-after question to the seller if no outcome was recorded. (The hours value is decision 49.)
- **Yes to refusing a 0% deposit, a deposit under $0.50, or a balance of 1 to 49 cents** at go-live (Q2).
- **FNO is not tax exempt today.** The tax-exempt question is parked in the backlog (B1) and blocks nothing.
- **You pick the pilot sellers later.** Admins can invite and onboard any seller, including test sellers.
- **Deferred to the backlog, not built:** carrier tracking (B2), a refund administration fee (B3), a take fee on shipping (B4), INFORM Consumers Act compliance beyond a warning (B5), counsel review (B6), Amazon's late shipment thresholds (B7).

## 3. Decisions

The launch gate always asks for the values in decisions 4, 24, 25, 26, 33, 35 and 36. It stays red while any of them is unset.

### A. Needed before any real money moves (launch blockers)

**1. Keep the rule that checkout, bookings and the header link can't be switched on in production until all six launch gate items are signed there?**
Recommended: Yes, as built. Only a Super Admin signs. An item can't be signed while something the system checks is red.
If you say nothing: Same. Production checkout, bookings and the header link stay off until all six are signed and `FNO_MARKET_PROD_UNLOCK` is set.
Where: M5h, OD22; APPROVED_RULES.md "Launch gate, drills and the nightly check"; `/admin/market/launch-gate`.

**2. If a sign-off is taken back, or its evidence turns red later, should the site switch checkout off by itself?**
Recommended: No. Today nothing switches off. The page says so and a Super Admin switches things off by hand (RUNBOOK section 13).
If you say nothing: No automatic switch-off. Build assumption.
Where: SP-M5h notes.

**3. Is a note you type, pointing to the Preview proof, enough for gate items 1 and 2 on production?**
Recommended: Yes. Preview and production have separate databases, so production can't see the Preview drills or test period. A Super Admin types where the proof is. Preview sign-offs are practice only.
If you say nothing: Same. Build assumption.
Where: BUILD_SPEC_M5.md M5h; APPROVED_RULES.md launch gate notes.

**4. How many clean days in a row must the books match Stripe before launch? (`launch.reconcileDays`)**
Recommended: 14 days in a row, with at least one refund, one lost bank dispute and one booking inside the period.
If you say nothing: Value unset, so gate item 2 can't be met and production checkout stays off.
Where: OD23; M5h.

**5. Which sellers count as "pilot sellers" for gate item 6?**
Recommended: Every seller that is Active and not marked as a test seller. Each must have finished Stripe onboarding, accepted the latest agreement, have no open requirements and have been refreshed from Stripe in the last 24 hours. You still choose who gets activated (already decided).
If you say nothing: Same definition. Build assumption.
Where: SP-M5h; BUILD_SPEC_M5.md gate item 6.

**6. Who reviews tax registrations, and for which states, before gate item 3 is signed?**
Recommended: You, with your own tax adviser, for every state you will ship to. Stripe Tax also needs a head-office address. Production already refuses checkout until Automatic tax is on.
If you say nothing: Item 3 can't be signed, so production checkout stays off. FNO is treated as an ordinary taxable business (B1).
Where: M5h gate item 3; B1; O1 in BUILD_SPEC.md.

**7. Should the "Fixer Market" link show in the site header after launch?**
Recommended: Off until you switch it on, as the very last step, after checkout and bookings have worked with real orders.
If you say nothing: Stays off. No header link, and market pages stay out of the sitemap and search results.
Where: OD22; `market.headerLink`.

### B. Money rules and payout timing

**8. Charge any minimum, maximum or fixed fee on top of the 15%?**
Recommended: None. The 15% is the only fee. The fee fields on the commercial terms (`minFeeCents`, `maxFeeCents`, `fixedFeeCents`) stay empty.
If you say nothing: No extra fees. The seller agreement fee section stays "TODO" until you fill it (see 75).
Where: SELLER_AGREEMENT_DRAFT.md fees; BUILD_SPEC.md SP-M1a. Build assumption.

**9. Pay affiliates their marketplace commission by hand, as today?**
Recommended: Yes. A Super Admin marks the commission paid, with a payment reference, on the Commissions page. No Stripe payout to affiliates.
If you say nothing: Same. Automatic affiliate payouts are not built (B10), and commission can't be paid until you confirm this.
Where: Q1, B10. Needs your explicit answer before commission goes live.

**10. When a commission that was already paid gets refunded, should "Pay all" net it off?**
Recommended: Yes. "Pay all" pays the net amount and closes the negative rows in one step. Paying one commission on its own pays it in full and leaves the negative row open for the next "Pay all".
If you say nothing: Same. Owner to confirm.
Where: B11.

**11. Should commission on simulated sales and test sellers' sales ever be paid?**
Recommended: No. "Pay all" skips them and the Commissions page lists them as "Simulated, not payable". A Super Admin can still mark one paid by hand.
If you say nothing: Same.
Where: B13.

**12. Should a suspended affiliate be paid?**
Recommended: Not for marketplace commission. "Pay all" refuses until they are active again. It does pay their ordinary commission and settles their refund rows. Both kinds could follow one rule if you prefer.
If you say nothing: Same.
Where: B14.

**13. Should a promo code also lower shipping, with FNO paying for it?**
Recommended: Yes, as Stripe applies it. A code that takes an order under $0.50 is refused.
If you say nothing: Same.
Where: Q7.

**14. Is it OK for FNO to earn nothing, or lose money, on an order where discount plus commission is bigger than our fee?**
Recommended: Yes. It is allowed and shown to admins. The sellers are still paid in full, and the ledger still balances.
If you say nothing: Same. Build assumption.
Where: BUILD_SPEC.md section 2 (money rules); M3 amendments finding 5.

**15. When one seller's part of an order has several items with different payout waits, should it wait for the longest?**
Recommended: Yes. Build assumption.
If you say nothing: Same.
Where: `fulfilment-core.ts`; M3 amendments.

**16. Can a suspended seller still ship orders that were already paid?**
Recommended: Yes. They can ship and finish paid orders. Payouts wait, and show "Seller isn't active", until they are reinstated.
If you say nothing: Same.
Where: Q5; RUNBOOK section 10.

**17. What if a seller owes us money and has no next payout?**
Recommended: R9 only covers taking it from future earnings. Nothing else is built, so admins see it under "What sellers owe us" on `/admin/market/payouts` and you decide how to collect it case by case.
If you say nothing: The debt stays on the books and nothing is collected.
Where: R9; RUNBOOK section 8.

**18. When may a Super Admin carry the card fee on a refund (the waiver)?**
Recommended: Only a Super Admin, with a written reason, and only where the seller did nothing wrong (for example a payment that arrived after the order had already expired). The waiver is one box on the refund form.
If you say nothing: The seller carries the card fee (R8). A Super Admin can still tick the waiver. Build assumption for when.
Where: R8; RUNBOOK sections 1 and 3.

**19. What happens to orders still waiting for Stripe's card fee on payout day?**
Recommended: They are skipped and wait for the next weekly payout. The Payouts page shows how many, and a Super Admin can use "Run now" once the fee is in.
If you say nothing: Same.
Where: B9.

**20. Hold a reserve back from New sellers, and for how long? (`reserves.newSellerBps`, `reserves.releaseDays`)**
Recommended: 10% of each New seller's net earnings, held 90 days after the order becomes eligible for payout. The terms row must also name a reserve. Only sellers on the New tier when their first payout runs have one, and a reserve only covers its own order.
If you say nothing: No reserve. The feature stays OFF until both policy values are saved.
Where: OD1, OD2; APPROVED_RULES.md "Reserves and the new-seller wait". Owner to confirm.

**21. Add extra payout days for New sellers on top of the ordinary wait? (`holds.newSellerDays`)**
Recommended: 7 extra days. This counts toward R7's 14 days, so the total is 14, not 21.
If you say nothing: The extra-days feature stays OFF. R7's 14-day wait for New sellers still applies, because that rule is already saved.
Where: OD3; R7.

**22. When does a seller stop being New?**
Recommended: An admin decides. There is no automatic promotion. "90 days old" counts from the day the seller became Active. R7's longer wait also ends after 90 days.
If you say nothing: Same.
Where: OD4, Q10.

### C. Disputes, refunds and cases

**23. Set the return window and return shipping rules? (`returns.windowDays`, `returns.shippingPayer`, `returns.restockingFeeBps`)**
Recommended: 30 days from delivery. The seller pays return shipping when the item is wrong or faulty, the buyer pays for a change of mind. No restocking fee. Each seller also states their own terms on the listing. Leave `returns.windowDays` unset if you want no platform default.
If you say nothing: Values unset, so return requests stay OFF.
Where: OD5; provisional rule on return policy.

**24. Set the buyer protection window and the most a claim can pay? (`protection.windowDays`, `protection.claimCap`)**
Recommended: 90 days from the estimated delivery date (or the service date for a booking). A claim pays at most what the buyer paid for that item or service (`line_amount_paid`). The alternative `order_amount_paid` covers that seller's whole part of the order.
If you say nothing: Unset, so buyer protection claims stay OFF and the launch gate stays red.
Where: OD6; provisional rule (90 days).

**25. Who pays when the seller's money can't cover a protection refund? (`protection.shortfallPayer`)**
Recommended: The seller first (reserve, unsent money, then next payouts), and FNO covers whatever is left right away. Other choices: seller only, or FNO covers all.
If you say nothing: Unset, so a protection refund can't be paid from the console. Gate stays red.
Where: OD7; SP-M5c.

**26. How long does a seller have to answer a case? (`cases.sellerResponseHours`)**
Recommended: 48 hours. After that the case goes to an admin. Nothing is refunded automatically.
If you say nothing: Unset, so buyers can't open a case. Gate stays red.
Where: OD8; provisional rule (48 hours).

**27. Who decides a case?**
Recommended: Any admin recommends. A Super Admin approves everything, including "no refund" and "replace it", because each lifts a payout hold. The same Super Admin may recommend and approve. An admin who owns the shop, works for it or is the buyer can do neither.
If you say nothing: Same.
Where: OD9; SP-M5c; R13.

**28. Should cases stop working while the marketplace switch is off?**
Recommended: Yes. Buyer pages close and the hourly job stops moving cases along. Payout holds already placed stay. Admins can still decide cases. The M5 spec wanted open cases to keep working, but the build brief said the opposite and was followed.
If you say nothing: Same. Owner to confirm.
Where: SP-M5b.

**29. How is the "estimated delivery date" worked out, and when can "not received" be reported?**
Recommended: Payment date plus the seller's handling days plus the automatic-delivery days. "Not received" opens on that date, or the day the order is marked delivered if earlier. For a service, from when it was marked complete or its booked end time. The 90 days run from the estimated date even if the item arrives later.
If you say nothing: Same.
Where: SP-M5b. Build assumption.

**30. Smaller case rules: seller answers once, buyer may withdraw, and no time limit to send an item back. OK?**
Recommended: The seller can answer once. A buyer can withdraw unless the item is already on its way back, and the payout hold stays until an admin releases it. There is no deadline for returning an item yet, so admins chase it. Five cases a buyer per day. Only a shop's owner gets the notices, at most one email an hour per case.
If you say nothing: Same.
Where: SP-M5b. Owner to confirm.

**31. Should "Replace it" lift the payout hold straight away?**
Recommended: Yes today, though nothing checks yet that the replacement was sent. A safer option is to keep the hold until an admin sees a tracking number.
If you say nothing: The hold lifts right away.
Where: SP-M5c. Build assumption.

**32. Can a buyer cancel a goods order before it ships?**
Recommended: No button. The buyer messages the seller, who can cancel and refund that part.
If you say nothing: Same.
Where: Q11.

**33. Who bears the cost of a lost bank dispute? (`disputes.lossBearer`)**
Recommended: The seller bears the disputed amount, taken from their reserve, unsent money or next payout. FNO bears all Stripe dispute fees.
If you say nothing: Unset. A lost dispute waits, with its payout hold, and shows "Needs a look". Gate stays red.
Where: OD10; provisional rule (seller pays).

**34. Are fraud losses always FNO's cost, or decided case by case?**
Recommended: Automatic: when the bank's reason is "fraudulent" and the policy is the recommended one, FNO carries the loss. Your provisional rule said FNO covers fraud losses "it chooses to cover". Say so now if you want case by case.
If you say nothing: Automatic, under the recommended policy only.
Where: OD10; APPROVED_RULES.md "Three things ... worth a second look".

**35. When do we take back money already sent to a seller after a dispute opens? (`disputes.reversalTiming`)**
Recommended: Only after a loss, or when we accept the dispute. Money not yet sent is held at once either way. The other choice takes sent money back as soon as the dispute opens.
If you say nothing: Unset, so taking money back after a dispute stays OFF. Gate stays red.
Where: OD11.

**36. How long does the seller have to send evidence, and how early do we submit? (`disputes.sellerEvidenceHours`, `disputes.submitBufferHours`)**
Recommended: The seller has 72 hours. FNO submits at least 48 hours before Stripe's due date.
If you say nothing: Unset, so dispute evidence stays OFF. Gate stays red. Missing Stripe's date loses the dispute.
Where: OD12.

**37. When is a bank dispute worth answering, and what about an early fraud warning?**
Recommended: A Super Admin decides each dispute. There is no rule, and nothing is accepted or answered automatically. An early fraud warning holds the order's payouts and goes to a queue, with no automatic refund. Refunding before a dispute opens avoids Stripe's dispute fee, so refund first if you will.
If you say nothing: Same. If nobody answers by the due date the dispute is lost.
Where: RUNBOOK sections 6 and 7 ("owner decides"); OD11.

**38. Who divides a bank dispute across sellers when one order has several?**
Recommended: A Super Admin. Until then every seller on that order has a payout hold and no loss is booked.
If you say nothing: Same.
Where: SP-M5d.

**39. On a lost dispute, do we keep our platform fee, and does sales tax stay as it was?**
Recommended: Our fee is not given back, so a seller can owe more than they earned on the order. Sales tax we owe does not change (Stripe Tax doesn't reduce it after a lost dispute). Please ask a tax professional about the tax part.
If you say nothing: Same. Build assumption, tax part not reviewed.
Where: SP-M5d; BUILD_SPEC_M5.md S9.

**40. After a dispute lost for only part of an order, may other refunds still go through? (B25)**
Recommended: Allow refunds up to what the bank did not take, counted per seller. Today any lost dispute stops every later refund on the order, including a seller's cancellation, which is wrong when the dispute was for only part of the payment. Not built.
If you say nothing: Today's behavior: no refunds after a lost dispute on that order.
Where: B25.

**41. A refund made in the Stripe Dashboard: how should it be assigned? (B8)**
Recommended: Today it only flags the order and holds every seller on it. A Super Admin releasing the review pays the seller in full, so the refund is FNO's cost, and they must tick a box saying so.
If you say nothing: Same.
Where: B8.

**42. If the buyer was repaid outside our refund form, or a refund bounced, how is it recorded? (B12)**
Recommended: A Super Admin can finish the review with a note even if the buyer hasn't been paid. For a refund that bounced after a case, the case reopens and a Super Admin sends it again or closes it by hand. You decide whether a bounced refund should also block "Finish review".
If you say nothing: Same.
Where: B12; RUNBOOK section 2.

**43. Does a refund bounced by the bank during the 14 clean days restart the count? (B26)**
Recommended: Yes. The bounce shows as a difference from Stripe until it is sent again, which breaks the streak.
If you say nothing: Same.
Where: B26; OD23.

### D. Bookings and services

**44. Allow rescheduling a booking?**
Recommended: No. Cancel and rebook. Rescheduling was never approved and is not built.
If you say nothing: Not built. Needs your explicit answer if you want it.
Where: Q4.

**45. If a buyer confirms a service early, is the seller paid sooner?**
Recommended: No. It is recorded only. The 7-day payout wait still runs.
If you say nothing: Same.
Where: Q3.

**46. When a buyer cancels a booking for free, does the seller carry the card fee?**
Recommended: Yes, as R8 says, with the Super Admin waiver available.
If you say nothing: Same.
Where: Q6; R8.

**47. Allow promo codes on bookings?**
Recommended: No. Not on the deposit, the balance or either.
If you say nothing: Refused at checkout.
Where: Q8.

**48. How long before a booking with no outcome is flagged, and should it ever close by itself? (`market.rules.bookingOverdueDays`)**
Recommended: Admins get one notice 3 days after the start, and it is listed under "Bookings with no outcome". Nothing closes by itself: the buyer isn't asked for the balance and the seller isn't paid until the seller says how it went.
If you say nothing: 3 days is used. No automatic close.
Where: B16. Owner to confirm.

**49. How many hours before a booking is the reminder sent? (`market.rules.bookingReminderHours`)**
Recommended: 24 hours (allowed 1 to 168). The buyer and the seller's owner and managers get one reminder on the site and by email. The morning-after question to the seller goes out at 9:00 in the seller's time zone. You already said yes to both. The visit's address is never in them.
If you say nothing: 24 is used. Reminders stop while the marketplace or bookings switch is off.
Where: B17.

**50. How are bookable start times set, and how far ahead can someone book?**
Recommended: Start times fall every service length from the opening time (a 60-minute service that opens at 9:00 starts at 9:00, 10:00 and so on). Buyers can look up to 365 days ahead, 60 days at a time. Times show in the seller's own time zone.
If you say nothing: Same. Build assumption (the booking spec's open questions on slot step, horizon, overnight services and time zone changes were not answered).
Where: SP-M4a; `slots-core.ts`.

**51. How is a deposit taxed?**
Recommended: Ask a tax professional. Stripe Tax decides at checkout and which address it uses for a service is not confirmed. Nothing in the build assumes an answer.
If you say nothing: Automatic tax runs as Stripe works it out. Not verified.
Where: BUILD_SPEC_M3M4_AMENDMENTS.md section 4 ("Not verified").

### E. Reviews, reports, credentials and scorecards

**52. Who can review, and until when? (`reviews.windowDays`)**
Recommended: The buyer of that item or service, once it is delivered or the booking completed, for 90 days. A refund, a case or a dispute doesn't remove the right. Nobody on the shop's team can review its work.
If you say nothing: Unset, so reviews stay OFF and nobody is asked for one.
Where: OD13.

**53. Check reviews before they appear? (`reviews.premoderate`)**
Recommended: Yes, for the pilot, with the same checks for every star rating. A review can only be turned down for six reasons, and none is "negative".
If you say nothing: Unset, so reviews stay OFF.
Where: OD14.

**54. Let buyers edit a review, and sellers reply? (`reviews.editWindowDays`, `reviews.sellerReply`)**
Recommended: One edit within 14 days, checked again. One seller reply, also checked. Sellers can report a review but never hide or delete it.
If you say nothing: Edit window unset keeps reviews OFF. Seller replies stay OFF until `reviews.sellerReply` is set.
Where: OD15.

**55. Who can report a listing, and what does a report do? (`reports.priorityThreshold`)**
Recommended: Any signed-in user, up to 10 a day. Three open reports raise a listing's priority. Only an admin hides a listing. Nobody is hidden automatically. The seller never learns who reported.
If you say nothing: Threshold unset, so listing reports stay OFF.
Where: OD16, OD17.

**56. Which badges can a seller earn, and how do they expire? (`badges.types`, `badges.expiryRule`)**
Recommended: License and Insurance only. An admin checks the issuer's own records, writes down what they looked at, and sets an expiry date. Expired badges vanish on their own.
If you say nothing: Unset, so credential badges stay OFF.
Where: OD18.

**57. Which categories require a license or insurance before a listing can go live or be booked?**
Recommended: None. You mark a category on `/admin/market/categories`. Services in other categories are allowed with no badge.
If you say nothing: No category requires one.
Where: OD19.

**58. What license rule applies to a listing that serves more than one state? (B15)**
Recommended: A category that needs a license needs a current one for every state in the listing's service area. A live listing can't add a state the seller has no license for. A seller can have one request waiting per kind and per state. An alternative is to let the listing go live and take bookings only in the licensed states.
If you say nothing: Same as recommended.
Where: B15.

**59. Who checks credentials?**
Recommended: Any admin. They record what they checked, where, and when before a badge can show. Seller-written license and insurance notes show as "Provided by the seller, not checked".
If you say nothing: Same.
Where: M5f; BUILD_SPEC_M5.md U7.

**60. What does a scorecard measure, and when does a score show? (`scorecard.metrics`, `scorecard.minOrders`)**
Recommended: Order problems, late shipments, response time, seller cancellations and rating. Admins and the seller only, never public. No automatic penalty or tier change. Under 10 orders no numbers are sent to anyone, only "N of 10 orders so far". Confirm that is how you read "nothing shown under 10 orders".
If you say nothing: Unset, so scorecards stay OFF. The 10-order reading stays as built.
Where: OD20; SP-M5g.

**61. What targets should a scorecard use? (`scorecard.defectTargetBps`)**
Recommended: Order defect rate under 1%. No target for late shipment, cancellation or response time yet, because Amazon's thresholds could not be confirmed.
If you say nothing: Unset, so scorecards stay OFF. No other targets.
Where: provisional rule (1%); OD20; B7.

**62. Cancel orders a seller never ships? (`sla.autoCancel`, `sla.cancelGraceHours`)**
Recommended: Off. An overdue order goes to an admin queue at `/admin/market/overdue`. If you turn it on, the seller gets one warning, then the order is canceled after 48 hours if there is still no tracking number.
If you say nothing: Off. Nobody is canceled automatically.
Where: OD21.

**63. While the marketplace is off, should overdue-order warnings and cancellations also stop?**
Recommended: Yes. The list still works. If you turn the marketplace back on, an order whose warning time ran out is canceled at the next nightly run without a second warning (if auto-cancel is on). Safer alternative: warn again.
If you say nothing: Same. Owner to confirm.
Where: SP-M5g.

**64. At what numbers should the INFORM Consumers Act warning appear? (`inform.salesCount`, `inform.grossCents`)**
Recommended: 200 sales and $5,000 (500000 cents) in 12 months, physical goods only. The warning starts at 75% of both and tells an admin to check whether the law applies. It does not say that it does.
If you say nothing: Unset, so the warning stays OFF.
Where: B5; SP-M5g.

### F. Privacy, access and security

**65. Add a check that requests come from our own site? (CSRF)**
Recommended: Yes, before launch. No page or API route checks where a request came from today. The sign-in cookie's own settings are the only protection.
If you say nothing: Nothing is added.
Where: B18.

**66. Stop accepting the scheduled-jobs secret in the web address?**
Recommended: Yes, after the cPanel jobs that use the address form are moved to the Authorization header. Vercel already sends the header. A secret in an address can end up in server logs.
If you say nothing: `/api/cron` keeps accepting `?token=`.
Where: B19.

**67. Keep a buyer's email in the audit log, and for how long?**
Recommended: Keep buyers by id only, and decide a retention period. Today every audit entry keeps the email of whoever acted, buyers included.
If you say nothing: Emails are kept with no end date.
Where: B20.

**68. How long can shop staff see a buyer's address?**
Recommended: Hide it some number of days after delivery (you choose). Today nothing hides it. Sellers only see the address on their own paid orders.
If you say nothing: It stays visible with no end date.
Where: B21. `/privacy` says sellers may use the address only for the order, and gives no number of days.

**69. Who can change a seller's tier?**
Recommended: Only a Super Admin who isn't part of the shop, recorded in the audit log. Any admin can still choose the tier when they create or invite a seller.
If you say nothing: Same. Owner to confirm.
Where: B23.

**70. What can an admin still do for their own shop?**
Recommended: Money, terms, tier and listing decisions need another admin. An admin can still activate, suspend or reinstate their shop, edit its profile, and take themselves off its team, all audited. Close that gap if you prefer.
If you say nothing: Same. Owner to confirm.
Where: B24; APPROVED_RULES.md "Admins who are part of a sale".

**71. Name a second Super Admin before launch?**
Recommended: Yes. An admin who bought the order or is on the seller's team can't refund, hold or deliver it, Super Admins included. With one Super Admin, nobody can act on that person's own orders.
If you say nothing: That person's own shop and purchases can't be refunded or held until a second Super Admin exists.
Where: security fixes, 2026-12-25.

**72. Can a seller buy from their own shop?**
Recommended: No. The owner, team members and anyone sharing the payout account are refused. Amazon and Etsy both ban it, and it keeps reviews honest.
If you say nothing: Refused.
Where: Q9.

**73. How does a reviewer's name show?**
Recommended: First name and last initial, fixed when the review is written. A name that looks like an email address shows as "A buyer". It doesn't update if they rename, and it stays if the account is deleted.
If you say nothing: Same.
Where: SP-M5e.

**74. What happens when a buyer asks to delete their account?**
Recommended: Nothing is built. A buyer with any order can't be deleted, because orders keep their buyer. Handle requests by hand and keep orders and the ledger as records.
If you say nothing: Same. Build assumption.
Where: SP-M5e.
Status 2026-12-27: owner approved the default. Status 2026-12-26: **implemented in text.** `/privacy` now says what a seller sees, what can be deleted on request, what stays and why, and how to ask. The 30-day promise now covers only what we don't have a reason to keep. Counsel has not reviewed it. Requests are still handled by hand.
**Still open (default approved: no number):** how long we keep orders, payments, tax records, cases, disputes and accepted terms after an account is deleted. The page gives no number because none is decided (B30).

### G. Wording and legal text only the owner can approve

All of these ship as "DRAFT, not counsel reviewed". A text that still carries the label isn't shown on production.

**75. Write and approve the seller agreement.**
Recommended: Fill every TODO in `SELLER_AGREEMENT_DRAFT.md` (fees, payout timing, holds and reserves, returns, disputes, response times, conduct, termination), then publish it on `/admin/market/documents` (the "Agreements" page).
If you say nothing: No agreement is published, so no seller can go live and gate item 4 stays red.
Where: OD24; M0a; `SELLER_AGREEMENT_DRAFT.md`.

**76. Write and approve the buyer terms.**
Recommended: Fill every TODO in `BUYER_TERMS_DRAFT.md` (price and tax, shipping, returns, bookings, protection, privacy). Checkout needs a published version with a required checkbox.
If you say nothing: No terms published, so checkout can't run on production and gate item 4 stays red.
Where: OD24; `BUYER_TERMS_DRAFT.md`.

**77. Write and approve the buyer protection policy.**
Recommended: Fill every TODO in `BUYER_PROTECTION_DRAFT.md`, then publish it as "Buyer protection". It must match the numbers in decisions 23 to 26.
If you say nothing: `/market/protection` doesn't exist and protection wording is hidden everywhere.
Where: OD24; `BUYER_PROTECTION_DRAFT.md`.

**78. How is the legal part handled without counsel (liability, governing law)?**
Recommended: You decide. The drafts mark these sections as needing wording and say counsel is not planned. Risk logged in B6.
If you say nothing: Those sections stay "TODO" and the documents can't be finalized.
Where: B6; D12; draft documents.

**79. Approve the prohibited items policy and its rule list.**
Recommended: Read `PROHIBITED_ITEMS_POLICY.md`, fill its blanks, and confirm the choices it lists (CBD, kratom, gift certificates and others). A full list replaced the placeholder on 2026-12-26. The keyword helper is still advice only.
If you say nothing: The list is used when admins review listings and on the seller's listing form. The policy itself stays unpublished, so `/market/prohibited-items` doesn't exist and the links to it lead nowhere.
Where: `PROHIBITED_ITEMS_POLICY.md`; `prohibited-policy.ts`; `prohibited-rules.ts`; M2c.

**80. Approve the review guidelines and the six rejection reasons as written.**
Recommended: Personal information, abusive or obscene, discriminatory, clearly false or misleading, suspected fake, unrelated. They are listed on the review form in plain words.
If you say nothing: The current wording stays.
Where: SP-M5e; OD24.

**81. Approve the badge and INFORM wording.**
Recommended: Badges say what was checked, for example "License checked 12 Jan 2027, TX". They never say "certified", "guaranteed" or "background checked". The INFORM text says "check whether this applies".
If you say nothing: The current wording stays.
Where: SP-M5f, SP-M5g.

**82. Who removes the "DRAFT, not counsel reviewed" label, and when?**
Recommended: You, by publishing the final text yourself as a new version. A published text can't be edited, only replaced.
If you say nothing: Drafts stay labelled and are refused on production.
Where: M0a; M3a AC6.

**83. How are intellectual property complaints handled?**
Recommended: As a queue item only: an admin dismisses it or unpublishes the listing by hand. There is no DMCA process, no designated agent and no notice procedure. Talk to an adviser before real sellers upload photos or text.
If you say nothing: Queue only.
Where: M5f; BUILD_SPEC_M5.md section 5.

### H. Limits fixed in code (could become settings)

None of these is a Setting today, so changing one takes a code release. The recommendation for each is to keep the number. Say which you want as a setting.

**84. Listing prices and order size.**
Recommended: A listing costs $1 to $10,000. Stripe's own card minimum of $0.50 also applies. No single amount can pass $1,000,000.
If you say nothing: Same.
Where: B22; `listing-rules.ts`, `money.ts`.

**85. How many listings, variants and photos?**
Recommended: 200 listings a shop, 20 options per listing, 10 media files per listing.
If you say nothing: Same.
Where: B22; `listing-rules.ts`.

**86. How big can a cart be?**
Recommended: 20 lines, 20 of each item, and 3 open checkouts a person at once.
If you say nothing: Same.
Where: B22; `cart-core.ts`, `checkout.ts`.

**87. Daily limits per person.**
Recommended: 5 new cases a day, 30 case messages an hour, 10 reviews a day, 10 listing reports a day.
If you say nothing: Same.
Where: B22; `case-core.ts`, `review-core.ts`, `report-rules.ts`.

**88. Other fixed numbers: invitations, scorecard period, low stock.**
Recommended: Seller invitation links last 14 days. Scorecards look at the last 90 days. "Low stock" shows at 5 or fewer.
If you say nothing: Same.
Where: B22; `invite-rules.ts`, `scorecard-core.ts`, `storefront-core.ts`.

**89. Booking calendar limits.**
Recommended: 70 weekly opening-hour rules and 200 day exceptions per seller. A slot search covers up to 60 days, up to 365 days ahead, up to 2,000 slots.
If you say nothing: Same.
Where: `availability-core.ts`, `slots-core.ts`. Not in B22. Build assumption.

### I. From the gap fixes of 2026-12-26 (not covered by the answer in 1a)

**90. Is a closed shop still paid for finished orders?**
Recommended: Yes, if it wasn't suspended when it closed. The usual wait and any hold still apply, and it takes no new orders. Say what should happen to money owed to a shop that was suspended when it closed. Today it stays with us.
If you say nothing: Same.
Where: B27; `payout-core.ts`.

**91. How old can a payout hold get before someone looks at it again, and is there a maximum?**
Recommended: Pick a number of days and save it as "Old payout holds" on `/admin/market`. Nobody has suggested one, so none is written here. There is no maximum.
If you say nothing: No list, and holds stay until an admin releases them.
Where: B28; `market.rules.holdReviewDays`.

**92. Are the choices behind sellers' own return terms right?**
Recommended: Every item needs them before review, and a change to them doesn't need a new review. They apply even when the platform's return policy isn't set. A restocking fee can be up to 50%, and an admin decides if it's taken.
If you say nothing: Same.
Where: B29; `return-terms.ts`.

### J. Rehearsal on production (SP-M6a, built, owner to confirm)

**93. Do drills run with real cards on production count for the launch gate there?**
Recommended: Yes. A pass counts when the order was paid on real Stripe, in test or live mode. A pass in live mode is only accepted on the unlocked production site, for an order whose Stripe checkout was a live one. A failure always counts, and simulated runs never do. Each site only counts its own runs. For a drill that hasn't passed on production, the person signing still says where the Preview result is, as in decision 3. A drill that failed there blocks the item. Recording a drill is now for Super Admins only. Until now any admin could.
If you say nothing: Same. Built, owner to confirm.
Where: `drills-core.ts`, `drills.ts`, `gate-core.ts`; `/admin/market/drills`.

**94. Can a few named people check out on production before the launch gate is signed?**
Recommended: Yes, through a Rehearsal switch that only a Super Admin can turn on. Production refuses it unless the site is unlocked, the marketplace is on, Stripe is in live mode, automatic tax is on and both lists have someone on them. It's also refused while checkout is on. If any of those is switched off later, rehearsal stops working by itself. Everyone who isn't listed reads "Checkout isn't open yet." It signs nothing, and service bookings still need their own switch, which production keeps locked until all six items are signed. So D3 and D4 can't be run in a rehearsal.
If you say nothing: The switch is off, so nobody can check out before the gate is signed. Built, owner to confirm.
Where: B31; `market.rehearsal`; `rehearsal-core.ts`, `rehearsal.ts`; `/admin/market`.

**95. Who can see the shop during a rehearsal, and who can be on the lists?**
Recommended: Browsing stays open to everyone while the marketplace is on, and the header link stays off. Up to 5 buyers and 5 sellers. A buyer is matched by the verified email on their account. Test sellers can't be listed.
If you say nothing: Same. Built, owner to confirm.
Where: B31; `market.rehearsal.buyerEmails`, `market.rehearsal.sellerIds`.

## 4. Owner-only setup steps before launch

Do these in order. Preview and production have separate databases, so the Policy, Rules, Terms, Agreements and Categories steps are done twice: once on Preview for the drills and again on production. Stripe steps are done in test mode first and again in live mode.

1. **Stripe test mode: turn on Connect.** In the Stripe Dashboard (test mode), enable Connect and finish the platform profile. Then open `/admin/market` and press "Run checks" to see Connect as "enabled".
2. **Stripe test mode: set up Stripe Tax.** Add the head-office address and the default tax code and behavior. Product tax codes look like `txcd_10000000` and are set per category on `/admin/market/categories` (a subcategory with none inherits its parent's).
3. **Add the test-mode webhook endpoint** for the `development` (Preview) site, using API version `2025-02-24.acacia`, and put its signing secret in the Vercel Preview environment as `STRIPE_WEBHOOK_SECRET`. As last checked on 2026-12-24 only Production had one. Events to add (the code handles exactly these):
   - `checkout.session.completed` and `checkout.session.expired`
   - `charge.updated` and `charge.refunded`
   - `refund.failed`
   - `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated` (the code accepts any `charge.dispute.*` event)
   - `radar.early_fraud_warning.created` (early fraud warnings)
   Without the secret, Preview can only use the "Check with Stripe" button on an order and "Sync from Stripe" on `/admin/market/chargebacks`.
4. **Stripe Dashboard settings, test and later live.** Keep Stripe **Workflows** OFF and **Smart Disputes auto-respond** OFF, or they could reverse transfers or answer disputes behind the ledger's back. Check the dispute fee amounts on FNO's account. Check the loss-liability setting (who covers negative balances on Express accounts). The code sets `debit_negative_balances` when it creates a seller's account, but that is not confirmed for Express accounts.
5. **Save the rules on `/admin/market`.** Nine rules are saved by the migration with the approved values (automatic delivery 14 days, payout wait 7, payout day Monday, New seller wait 14, New seller period 90, checkout hold 30 minutes, balance due 7 days, service payout wait 7, free cancellation 48 hours). The other two use 3 days (`market.rules.bookingOverdueDays`) and 24 hours (`market.rules.bookingReminderHours`) until you save them. Check all eleven, and save the two to confirm them. A twelfth, "Old payout holds" (`market.rules.holdReviewDays`), is empty until you pick a number, and works that way (decision 91).
6. **Save the policy values on `/admin/market/policy`** (Super Admin). Press "Use the recommended value" on each row you approved, or "Fill the empty fields with the recommended values", then Save. Every row starts "Not set". Clearing a value switches its feature off again. The 29 keys:

| Policy key | Recommended | Stays off until it is set |
|---|---|---|
| `reserves.newSellerBps` | 1000 (10%) | Seller reserves |
| `reserves.releaseDays` | 90 | Seller reserves |
| `holds.newSellerDays` | 7 | The extra new-seller payout wait |
| `returns.windowDays` | 30 | Return requests |
| `returns.shippingPayer` | `seller_when_faulty` | Return requests |
| `returns.restockingFeeBps` | 0 | Return requests |
| `protection.windowDays` | 90 | Buyer protection claims (gate always asks) |
| `protection.claimCap` | `line_amount_paid` | Buyer protection claims (gate always asks) |
| `protection.shortfallPayer` | `seller_then_platform` | Paying out a protection refund (gate always asks) |
| `cases.sellerResponseHours` | 48 | Opening a case (gate always asks) |
| `disputes.lossBearer` | `seller_goods_platform_fraud` | Booking the cost of a lost dispute (gate always asks) |
| `disputes.reversalTiming` | `after_loss_or_accept` | Taking money back after a dispute (gate always asks) |
| `disputes.sellerEvidenceHours` | 72 | Dispute evidence (gate always asks) |
| `disputes.submitBufferHours` | 48 | Dispute evidence (gate always asks) |
| `reviews.windowDays` | 90 | Reviews |
| `reviews.premoderate` | 1 (on) | Reviews |
| `reviews.editWindowDays` | 14 | Reviews |
| `reviews.sellerReply` | 1 (on) | Seller replies to reviews |
| `reports.priorityThreshold` | 3 | Listing reports |
| `badges.types` | `LICENSE,INSURANCE` | Credential badges |
| `badges.expiryRule` | `admin_sets_date` | Credential badges |
| `scorecard.metrics` | all five | Seller scorecards |
| `scorecard.minOrders` | 10 | Seller scorecards |
| `scorecard.defectTargetBps` | 100 (1%) | Seller scorecards |
| `sla.autoCancel` | 0 (off) | Overdue order handling |
| `sla.cancelGraceHours` | 48 | Canceling overdue orders |
| `inform.salesCount` | 200 | The INFORM warning |
| `inform.grossCents` | 500000 | The INFORM warning |
| `launch.reconcileDays` | 14 | The launch gate (always asks) |

   The gate always asks for the bank dispute, buyer protection and clean-days values. It asks for the others once something uses them.
7. **Publish the commercial terms** on `/admin/market/terms` (Super Admin): the GLOBAL row (15% take, sellers pay card fees, FNO funds commission and member discounts), plus a Tier row for New sellers if you want a reserve or extra wait. Preview's test seed already has a GLOBAL row. Production gets one only from this page.
8. **Publish the four documents** on `/admin/market/documents` (Prohibited Items Policy, seller agreement, buyer terms, buyer protection) once the wording in group G is final. Publish the Prohibited Items Policy first, as its own document: the other three link to it at `/market/prohibited-items`. It isn't part of gate item 4, and nobody has to accept it.
9. **Set up affiliate commission rules** for the Marketplace on the affiliate's page (rule scope "MARKET", percentage only), if any affiliates will earn on market sales.
10. **Invite and onboard two test sellers** from `/admin/market/sellers` and finish Stripe's hosted Express onboarding by hand, using Stripe's test values (SMS code `000-000`, a test date of birth, address `address_full_match`, a test ID number). Playwright can't do this part.
11. **Record drills D1 to D12 in Preview** (Super Admin) at `/admin/market/drills`, with real Stripe test cards and the two test sellers. A pass needs a paid order, and a pass on simulated Stripe doesn't count. The gate checks D1 to D4 (goods, refunds, booking, cancellations) and D11 (rollback). The rest are your proof it works. Stripe test cards and outcomes: `4000000000002685` (not received), `4061219946393810` (fraud, asynchronous), `4000000000001976` (inquiry), `4000000000005423` (early fraud warning), with `winning_evidence`, `losing_evidence` or `escalate_inquiry_evidence` as the evidence text to set the result.
    D1 two-seller order, paid and paid out. D2 partial then full refund after payout. D3 booking, deposit to release. D4 booking canceled before and after the cutoff, and a no-show. D5 return case. D6 protection claim with too little seller money. D7 not-received dispute, winning. D8 not-received dispute, losing. D9 two inquiries, one refunded, one escalated. D10 early fraud warning. D11 hide the storefront and pause payouts with open orders. D12 replay every D7 and D8 webhook.
12. **Run the clean test period.** Scheduled jobs don't run on Preview, so a Super Admin presses "Run for a day" for each day on `/admin/market/ledger`, under "Compare with Stripe". You need `launch.reconcileDays` clean days in a row, with a refund, a lost dispute and a booking inside them. Use "Check history" to see each day.
13. **Go to production in Stripe.** Turn on Connect and Stripe Tax in live mode. Add the same webhook events to the live endpoint (it already exists and holds `STRIPE_WEBHOOK_SECRET`). Repeat step 4 in live mode.
14. **Review tax registrations** for every state you ship to (decision 6).
15. **Repeat steps 5 to 9 on production.** Documents still labelled "DRAFT, not counsel reviewed" are refused there.
16. **Name the pilot sellers** (you choose). Each finishes live Connect onboarding. On `/admin/market/sellers` press "Refresh from Stripe" so the gate sees a check from the last 24 hours.
17. **Release to production.** Merging to `main` is yours to authorize. The scheduled jobs in `vercel.json` (`market-sweep`, `market-reconcile`, `market-credentials`, `market-cases`, `market-chargebacks`, `market-scorecards`) only start running on production after that.
18. **Record the rollback target** on `/admin/market/launch-gate`, item 5: the Vercel deployment to go back to. It must already have the order pages, the Stripe webhook and the launch gate.
19. **Sign the six launch gate items** on production at `/admin/market/launch-gate` (Super Admin):
    1. Full runs for goods and a booking, with a refund and a cancellation (for each drill that hasn't passed on production, type where the Preview proof is).
    2. The ledger matched Stripe for the whole test period (type where the Preview proof is).
    3. Live Connect and Stripe Tax are on, and tax registrations were reviewed.
    4. Seller agreement and buyer terms are published and accepted.
    5. You can roll back.
    6. Every pilot seller can be paid.
20. **Set `FNO_MARKET_PROD_UNLOCK=1`** in the Vercel production environment and redeploy. This is the last step and belongs to M6, which is not done yet. Never remove it later to stop sales: once real orders exist it also stops refunds and payments. Use the Marketplace switch.
21. **Then switch things on, in this order,** on `/admin/market`: Stripe mode "live", Automatic tax, Marketplace, Checkout, Service bookings, and last the Header link. Keep the rollback steps (RUNBOOK section 13) handy.

### Rehearsal on production

This is for a first real sale before the gate is signed (decisions 93 to 95). It uses real cards and real money. It replaces the order of steps 13 to 21 above where the two differ.

1. **Turn on Connect and Stripe Tax in live mode**, and check the tax registrations (steps 13 and 14).
2. **Add the 11 webhook events from step 3 to the live endpoint.** It already exists. Keep its signing secret, which is the `STRIPE_WEBHOOK_SECRET` that production already has.
3. **Publish the final documents and the commercial terms** on production (steps 7 and 8). Drafts are refused there.
4. **Save the rules and the policy values** on production (steps 5 and 6).
5. **Unlock the site:** set `FNO_MARKET_PROD_UNLOCK=1` in Vercel and redeploy. Live mode can't be chosen before this. Then switch on Stripe mode "Live", Automatic tax and Marketplace on `/admin/market`. From here on anyone can browse `/market`.
6. **Onboard the pilot seller in live mode**, then press "Refresh from Stripe". D1 needs two sellers. You can't buy from a shop you own or work for.
7. **Fill in both lists** under Rehearsal on `/admin/market`. The buyer's email has to be verified.
8. **Turn Rehearsal on.**
9. **Have the seller list something for 50 cents** with free shipping, and approve it. Stripe doesn't take less than 50 cents.
10. **Buy it** with a real card.
11. **Record the drills on production** at `/admin/market/drills` as you finish them: D1, D2 (the refunds, after the payout) and D11. D3 and D4 are bookings, and production keeps Service bookings locked until the gate is signed. Run those two on Preview, and say where the results are when you sign item 1.
12. **Sign the six gate items** when each one is ready. Items 2 to 6 need the same as before.
13. **Turn Checkout on.** This also turns Rehearsal off, and writes an audit row saying so, so switching Checkout off again later closes it to everyone instead of reopening it to the lists.

## 5. Known gaps not built

- **No DMCA or takedown process.** IP complaints are a queue item only. No designated agent. See decision 83.
- **Rescheduling a booking** is not built (decision 44).
- **Automatic commission payouts to affiliates** are not built (B10, decision 9).
- **Protection against requests from other sites (CSRF)**, the scheduled-jobs secret in the web address, the buyer's email in the audit log, and how long shop staff see a buyer's address are all open (decisions 65 to 68).
- **Digital goods can't be bought.** Checkout says "Digital items can't be bought yet."
- **A refund doesn't put anything back in stock.**
- **No carrier tracking feed,** so delivery is the buyer's tap or the 14-day timer (B2). No shipping labels.
- **No private file uploads.** Photos and files for a bank dispute are added in the Stripe Dashboard.
- **No seller appeals, no automatic tier changes or penalties, no product recall process, no identity or background-check badges, no INFORM identity checks.** Only the early warning exists.
- **No time limit for returning an item** after a return is approved, and "Replace it" doesn't check the replacement was sent.
- **Real Stripe has not been exercised yet,** as far as the build notes show. The simulated Stripe was used for building and tests, and no real test-mode payment is recorded. Things the docs list as not verified until a test-mode payment: that a transfer reversal's source is the `trr_` id (reconciliation relies on it), how Stripe splits a coupon across lines and shipping, whether capture is asynchronous on this API version, which address Stripe Tax uses for a service, the $0.50 card minimum, the dispute fee amounts, and who covers negative balances.
- **The end-to-end test files are written but not run.** There are 19 `tests/e2e/market-*.spec.ts` files. Their results aren't recorded in these docs.
- **The new pages have not been checked in a browser,** per the build notes. Screens, dark mode and phone layouts still need a look.
- **The header link can stay visible up to an hour** after you switch it off, for someone already on the site. The page behind it is gone within about 30 seconds.
