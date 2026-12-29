# Fixer Market runbook

What to do when something happens with an order, a payout, a dispute or the site itself. Every step uses the admin pages as they work today.

**How to read this**

- Words in bold are what you see on the screen. Pages are given by their address, such as `/admin/market/orders`.
- "Any admin" means ADMIN or SUPER_ADMIN. Most steps that move money need a Super Admin, and the server checks it again.
- An admin who bought the order, owns the shop or is on its team can't act on it. That covers refunds, holds, delivery, paying one part by hand, cases, disputes and listing decisions. Ask another admin.
- "Owner decides" means there's no approved rule. Look in [APPROVED_RULES.md](APPROVED_RULES.md), and don't make one up while a buyer waits.
- The Preview site can use simulated Stripe. Nothing there is real money.

## Reading the ledger

The entries are at `/admin/market/ledger` under **Entries**. Entries are never changed. A correction is always a new set of entries.

Every event adds up to zero. A plus means money came in, a cost went up or a debt went down. A minus is the other way round. So a minus on **Owed to sellers** means we owe the seller more, and a plus means we owe them less.

After any refund or dispute, check two things: the event's entries add up to zero, and the next check against Stripe has no problems.

## 1. Partial or full refund

**Who:** Super Admin.

If the buyer has a case open about it, decide the case instead (sections 3 and 4).

1. Open the order from `/admin/market/orders`.
2. Under **Refund the buyer**, type an amount beside each item and the shipping. For a full refund, press **Fill in everything that's left**. Amounts are before sales tax, which is added in proportion.
3. Fill in **Why are you refunding this?**
4. The seller carries the card fee Stripe keeps (R8). Only if we should carry it, tick **We'll cover the card fee** and say why. Owner decides when that's right.
5. Press **See what this does** and read who pays what.
6. Press the red button with the amount on it. If the page says there's no clear answer from Stripe, don't refund again. Press **Check with Stripe** beside that refund after a few minutes.

A refund can't be taken back. It doesn't put anything back in stock.

**Ledger:** one **Refund** event.

| Account | Sign | What it is |
|---|---|---|
| **Refunds in progress** | minus | What the buyer gets, tax included |
| **Owed to sellers** | plus | The seller's part |
| **Platform revenue** | plus | Our fee, given back |
| **Sales tax owed** | plus | The tax in the refund |
| **Discounts we funded** | minus | Only when we paid for a discount |

These can follow it:

- **Paid from the seller's reserve**: plus on **Seller reserves**, minus on **Owed to sellers**.
- **Taken back from a seller**, when they were already paid: plus on **Payouts in progress**, minus on **Owed to sellers**.
- **Commission taken back**: plus on **Owed in commission**, minus on **Platform revenue**.
- **Card fee waived**: plus on **Processing costs**, minus on **Owed to sellers**.

## 2. A refund that failed

**Who:** any admin can look. A Super Admin sends money.

Admins get a notice. There are two kinds, and they're handled differently.

**Stripe refused it.** The refund shows as **Failed** on the order. Nothing went into the ledger and the amounts can be refunded again. Read the reason, fix what it says, then do section 1 again. If the seller had canceled that part, the order also has a hold saying it **Needs a review**. The hold goes once the new refund goes through.

**The bank sent it back later.** The order says **This order needs a look**, payouts for it are on hold, and the refund shows as failed. The ledger still says the buyer was refunded.

1. Open the refund in Stripe and find out why it came back.
2. If the refund came from a case, that case is open again at `/admin/market/cases`. An admin recommends sending it again and a Super Admin approves (section 4). If the buyer got the money another way, a Super Admin uses **Close as refunded** there.
3. If there was no case, the order page can't send it again. Owner decides how the buyer is paid. See B12 in APPROVED_RULES.md.
4. When it's sorted out, a Super Admin presses **Finish review** on the order, says why and ticks the box. That releases the hold and the seller can be paid.

**Ledger:** nothing for a refund Stripe refused. For one the bank sent back, the **Refund** event stays. Sending it again from the case adds the money going out once more without charging the seller twice. Until then the check against Stripe can show a difference for it.

## 3. A return

**Who:** any admin recommends, a Super Admin approves.

1. Open the case from `/admin/market/cases`. The payout for that seller's part of the order is already on hold.
2. Read the messages, the seller's answer and the return tracking.
3. Under **Recommend a decision**, choose what should happen, fill in **Reason** and press **Save recommendation**. The buyer and the seller both read the reason once it's approved.
4. If the item isn't back yet, the page asks **Why shouldn't the refund wait for the item?** Only fill that in when there's a reason not to wait. Owner decides when that's right.
5. A Super Admin presses **See who pays**, reads it, and presses the button that approves the refund with its amount.
6. If it doesn't finish, press **Finish** a few minutes later. That can't refund the buyer twice. For a booking paid in two goes, use the button that sends the missing amount.

What return terms apply is in OD5. We never pay for a return with our own money. What the seller can't cover stays their debt.

**Ledger:** the same as section 1. There's never a **Buyer protection costs** entry for a return.

## 4. A buyer protection claim

**Who:** any admin recommends, a Super Admin approves.

1. Open the case from `/admin/market/cases` and check the tracking, the delivery date and the seller's answer.
2. Recommend and approve as in section 3.
3. Before approving, read **Who pays**. It shows what comes from the seller's reserve, from money we haven't sent, from what we take back, and from their next payouts. The line **Fixer Nation covers** is our cost.

While `protection.shortfallPayer` isn't set at `/admin/market/policy`, these claims can't be refunded. Which claims to accept is in OD6 and OD7. Anything else, owner decides.

**Ledger:** the same as section 1. If we cover part of it, there's one more event, **Covered by us, from a buyer case**: plus on **Buyer protection costs**, minus on **Owed to sellers**.

## 5. A question from the bank (inquiry)

**Who:** any admin writes the answer. A Super Admin sends it or refunds.

The bank asked something. No money has moved, and the payout for the order is on hold.

1. Open it from `/admin/market/chargebacks`. The status is **Bank question to answer** and the page says when the answer is due.
2. To give the money back, refund **the whole order** as in section 1. A partial refund is refused while the question is open, and accepting a loss isn't possible because there isn't one.
3. To answer it instead, do steps 3 to 6 of section 6.

If the bank turns it into a dispute, the order can't be refunded any more. Go to section 6.

**Ledger:** nothing while it's only a question. **Ledger entries for this dispute** says there are none. A full refund gives the entries in section 1.

## 6. A bank dispute, from open to the end

**Who:** any admin writes the evidence. A Super Admin divides, sends, accepts and syncs. An admin who's the buyer or on the seller's team can do none of it, and **Sync from Stripe** skips their own orders.

**When it opens**

1. Open it at `/admin/market/chargebacks` under **Needs us**. If it isn't there, a Super Admin presses **Sync from Stripe**.
2. When the order has several sellers, fill in **Who it's about** and press **Save who it's about**. Until then they're all on hold.
3. Press **Fill in from the order**. Read every box and take out what the bank doesn't need.
4. Read what the seller told us, if they answered.
5. Press **Save draft**. Photos and files can only be added in Stripe.
6. Press **Send to the bank** and confirm. This works once and can't be changed.

To give up instead, press **Accept the loss** and confirm. That can't be undone. Without an answer by the due date, the dispute is lost. Whether a case is worth answering, owner decides.

**Ledger when the bank takes the money:** **Bank dispute money at Stripe**: minus on **Platform cash** (the amount plus Stripe's fee), plus on **Disputes in progress** (the amount), plus on **Dispute costs** (the fee). We carry Stripe's fee.

**If we win.** Nothing to do. The hold goes by itself once the money is back in the ledger. **Ledger:** plus on **Platform cash**, minus on **Disputes in progress**. That account is back to zero for this dispute.

**If we lose.** Check **The money** on the dispute page. Who pays follows the policy that was in force when it opened (OD10): normally the seller, and we carry losses where the bank's reason is fraud. **Ledger:** **Lost bank dispute**: minus on **Disputes in progress**, plus on **Owed to sellers** (the seller's share), plus on **Dispute costs** (ours). Money taken back from the seller and commission follow as in section 1. Sales tax doesn't change. The order can't be refunded after this, because the bank already paid the buyer.

**If a loss turns into a win later.** It's booked by itself and admins are told when commission has to be sorted out by hand. **Ledger:** the money coming back, then **Dispute won after a loss**, which is the loss the other way round. The first loss stays in the list.

If the page says **Needs a look** in the list, open the dispute. The yellow box says what's missing. The usual reasons are that it isn't divided yet, or that the policy isn't set.

## 7. An early fraud warning

**Who:** Super Admin.

The card network thinks the card's owner didn't make the payment. Payouts for the order are on hold and nothing was refunded.

1. Find it under **Fraud warnings** at the top of `/admin/market/chargebacks`. Press **See the order**.
2. Look at the buyer, the address and whether it was shipped. Refund it (section 1) or leave it. Owner decides: there's no rule for this.
3. Back at the warning, fill in **What did you decide?** and press **Mark as handled and lift the hold**.

Refunding before a dispute avoids Stripe's dispute fee. Do the refund first, because step 3 lets the seller be paid.

**Ledger:** nothing for the warning. A refund looks like section 1.

## 8. Money we couldn't take back, and a seller who owes us

**Who:** any admin can look. Nobody has to act right away.

1. The order says we couldn't take the amount back and that it comes out of the seller's next payout.
2. See the total under **What sellers owe us** at `/admin/market/payouts`.
3. The next payout to that seller is smaller by that amount. Nothing needs pressing.

A seller who has stopped selling won't have a next payout. How to collect it then, owner decides (R9 only covers taking it from earnings).

**Ledger:** no **Taken back from a seller** event, because it didn't happen. **Owed to sellers** stays plus for that order. When a payout covers it, you'll see **Debt taken from a payout**: minus on the order with the debt, plus on the order that paid.

## 9. Pausing payouts

**Who:** Super Admin.

1. Open `/admin/market/payouts` and press **Pause payouts**. Say why and confirm.
2. Check that **Payouts are paused** shows at the top.
3. To start again, press **Start payouts again** and say why. If a payout day was missed, the next daily run pays.

While paused, no seller is paid and no reserve is released. Refunds still work, and so does taking money back. To stop one order only, open it and press **Hold payout** beside that seller.

**Ledger:** nothing for the pause. There are no new **Payout to a seller** or **Reserve released** events until it ends.

A payout that was being sent at that moment may still go through. Look for **Checking with Stripe** on the order.

## 10. Suspending a seller who has open orders

**Who:** Super Admin.

1. Open the seller from `/admin/market/sellers` and press **Suspend**. Give the reason and press **Suspend seller**.
2. Their listings leave the storefront at once and nobody can buy from them.
3. They can still open, ship and finish what was already paid for (Q5). Payouts wait, and show as **Seller isn't active**.
4. Go through their open orders at `/admin/market/orders`. For any that won't be sent, refund the buyer (section 1).
5. To undo it, press **Reinstate**. What's due goes out with the next payouts.

**Close account** is final, so don't use it for a suspension. When to suspend, and how long payouts may wait, owner decides.

**Ledger:** nothing for the suspension itself.

## 11. Hiding the storefront

**Who:** Super Admin.

1. Open `/admin/market` and switch off **Checkout**, **Service bookings** and **Rehearsal**.
2. Switch off **Header link**.
3. Switch off **Marketplace**.

It takes up to 30 seconds. Someone who was on the site within the last hour can still see the link in the header once more. The page behind it is gone by then.

| Keeps working | Stops |
|---|---|
| Buyers' and sellers' pages for orders and bookings they already have | The storefront, the cart, checkout and new bookings |
| Shipping, delivery and refunds | Buyer cases: buyers can't open the pages, and the hourly job doesn't move them on. Admins can still decide them |
| Bank disputes, payment news from Stripe and payouts | Reviews and booking reminders |

A buyer who was already on Stripe's payment page can still pay for up to 30 minutes, and that order counts. Payouts keep running. If they should stop too, do section 9.

**Ledger:** nothing for the switch. Payments that were already on their way still show up.

## 12. The ledger doesn't match Stripe

**Who:** any admin can read it. A Super Admin runs a check.

Every night the site compares the day before with Stripe. Admins get a notice when something is wrong or a check didn't finish. On the Preview site nightly jobs don't run, so a Super Admin has to press **Run for a day** each day.

1. Open `/admin/market/ledger` and go to **Compare with Stripe**.
2. In **Check history**, press **Show** beside the day.
3. If the check failed or didn't finish, that isn't the same as clean. Put the date in and press **Run for a day** again.
4. For each difference, look up the id in Stripe, then open the order it belongs to. Common causes: a refund or reversal somebody made in the Stripe Dashboard, and a dispute we haven't read yet.
5. For a payment, open the order and press **Check with Stripe**. For a dispute, press **Sync from Stripe** at `/admin/market/chargebacks`. For a refund made in Stripe's Dashboard, see B8 in APPROVED_RULES.md.
6. Run the day again. Only a later clean check makes the day count.

Never fix a difference by making a second refund or payout. If you can't explain it, pause payouts (section 9) and get a developer. No admin page can post a correction.

**Ledger:** checking changes nothing.

## 13. Rollback

**Who:** Super Admin for the switches. The person with access to Vercel for the last step.

Do these in order, and stop as soon as the problem is gone.

1. Open `/admin/market` and switch off **Checkout**, **Service bookings** and **Rehearsal**. No new money comes in.
2. Switch off **Header link** and **Marketplace** (section 11).
3. If money could be going out wrong, pause payouts (section 9).
4. Only when the code itself is the problem, go back to the recorded deployment. It's on `/admin/market/launch-gate`, item 5, beside **Go back to:**. In Vercel, open the project, find that deployment under Deployments and choose Instant Rollback.

Things to know before step 4:

- **Never roll back a marketplace migration.** The database stays as it is. The tables hold real orders and the ledger.
- The deployment you go back to must already have the marketplace's order pages and the Stripe webhook. Without them, buyers lose their orders and Stripe's messages fail. It must also have the launch gate, so `/admin/market/launch-gate` opens there. Check both when item 5 is signed, and sign it again when the target changes.
- After an Instant Rollback, new pushes don't go live until somebody undoes it in Vercel.
- The switches are in the database, so they stay off after going back.
- If you had to go back to a deployment from before the launch gate, don't touch **Checkout**, **Service bookings** or **Header link** while you're on it. That older code doesn't check the sign-offs, so it would turn them on without asking. Finish steps 1 and 2 before you go back, and wait until the newer code is live again before you turn anything on.

Afterwards, check three things:

1. An existing order opens for its buyer.
2. In Stripe, the newest webhook deliveries succeeded. Send again any that failed. Getting one twice changes nothing.
3. The next nightly check is clean (section 12).

Turning checkout, bookings or the header link back on needs all six items at `/admin/market/launch-gate` to be signed. Only a deployment that has the launch gate checks this. Taking a sign-off back doesn't switch anything off, so do step 1 yourself.

**Ledger:** nothing for the rollback. Payments, refunds and disputes that were already running keep adding entries.
