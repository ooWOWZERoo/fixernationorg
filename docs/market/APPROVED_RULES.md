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
| B11 | **Settling the negative row after a paid commission is refunded** | The affiliate's total goes down by the refunded commission, but nothing ever closes that row. If an admin pays the lower total and marks the full entries as paid, the ledger records more than was sent, and the same amount comes off again next time. Until this is decided, record what was really paid. |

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
| Q2 | 0% deposit on a service | Not allowed to book. A listing needs a deposit above 0%. | Review default |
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
